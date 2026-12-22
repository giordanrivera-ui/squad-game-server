const crypto = require('crypto');
const { logTransaction, prepareForClient, RANK, getRankIndex } = require('./utils');
const { markPlayerAsDead } = require('./combat.js');
const { weaponTemplates } = require('./weapons.js');

// ==================== GUARD SETTINGS (adjust these) ====================
// When a guard catches the player during "Attack military barracks", they pick
// Fight or Run. The keys are weapon names from weapons.js: it's the gun the
// guard holds, and the gun the player wins.
//   fightDamage: health lost when a fight is lost [min, max] (armor doesn't help)
//   runChance:   chance (0-1) to get away unhurt, before stealth
//   lowRankFight: fight chance is multiplied by this for low ranks (optional)
const GUARDS = {
  'Remington R1 Enhanced': { fightDamage: [15, 30], runChance: 0.70 },
  'Mossberg 590 Shotgun':  { fightDamage: [30, 45], runChance: 0.80 },
  'H&K UMP5':              { fightDamage: [40, 55], runChance: 0.60, lowRankFight: 0.7 },
};
// Ranks below this one count as low rank.
const LOW_RANK_BELOW = RANK['Corporal'];
// Fight chance = boosted power / (boosted power + the gun's power), where boosted
// power = player's power x FIGHT_POWER_BOOST. Raise the boost for easier fights.
const FIGHT_POWER_BOOST = 2;
const MIN_FIGHT_CHANCE = 0.10;
const MAX_FIGHT_CHANCE = 0.95;
// Each point of stealth adds this much to the run chance.
const RUN_CHANCE_PER_STEALTH = 0.01;
const MAX_RUN_CHANCE = 0.95;
// Health lost when running goes wrong [min, max]. Never kills the player.
const RUN_DAMAGE = [5, 15];
// How long the player has to choose. No answer counts as Run.
const DECISION_MS = 10000;
// Extra time for a last-second answer to arrive over a slow connection.
const DECISION_GRACE_MS = 1500;

const DECISION_OPTIONS = [
  { id: 'fight', label: 'Fight', detail: "Take his gun, or get shot and lose the cash" },
  { id: 'run', label: 'Run', detail: "Keep the cash, but you might get hurt" },
];

// Decisions waiting for an answer: email -> { id, busy, timeoutId }.
// The reward itself is saved on the player (pendingOpDecision), so a server
// restart can't lose it.
const waiting = new Map();

const randomBetween = ([min, max]) => Math.floor(Math.random() * (max - min + 1)) + min;

function isLowRank(experience) {
  return getRankIndex(experience) < LOW_RANK_BELOW;
}

function getFightChance(overallPower, guardGun, lowRank = false) {
  const gunPower = weaponTemplates.find(w => w.name === guardGun).power;
  const power = Math.max(0, Number(overallPower) || 0) * FIGHT_POWER_BOOST;
  const chance = Math.min(MAX_FIGHT_CHANCE, Math.max(MIN_FIGHT_CHANCE, power / (power + gunPower)));
  return lowRank ? chance * (GUARDS[guardGun].lowRankFight ?? 1) : chance;
}

function getRunChance(guardGun, stealth) {
  const bonus = Math.max(0, Number(stealth) || 0) * RUN_CHANCE_PER_STEALTH;
  return Math.min(MAX_RUN_CHANCE, GUARDS[guardGun].runChance + bonus);
}

// What gets saved on the player until they choose.
function createPendingDecision(operation, guardGun, lowRank, displayName, outcome) {
  return {
    id: crypto.randomUUID(),
    operation,
    guardGun,
    lowRank,   // rank when the guard appeared, so it matches the prompt
    displayName,
    money: outcome.money,
    extraMessage: outcome.message,   // broken bone text, if any
    rawDamage: outcome.rawDamage,
    actualDamage: outcome.actualDamage,
    totalDefense: outcome.totalDefense,
    bulletsStolen: outcome.bulletsStolen,
  };
}

// Applies the choice to the player object `p` and returns what happened.
function applyChoice(p, pending, choice) {
  const gun = weaponTemplates.find(w => w.name === pending.guardGun);
  const health = Number(p.health) || 0;
  let money = pending.money;
  let stolenWeapon = null;
  let damage = 0;
  let failed = false;
  let message;

  if (choice === 'fight') {
    if (Math.random() < getFightChance(p.overallPower, pending.guardGun, pending.lowRank)) {
      stolenWeapon = { ...gun, value: gun.cost || 0 };
      message = `You overpowered the guard, took his ${gun.name} and escaped with $${money}!`;
    } else {
      damage = randomBetween(GUARDS[pending.guardGun].fightDamage);
      money = 0;
      failed = true;
      message = `The guard shot you with his ${gun.name}. You got away, but dropped the cash.`;
    }
  } else if (Math.random() < getRunChance(pending.guardGun, p.stealth)) {
    message = `You outran the guard and escaped with $${money}!`;
  } else {
    damage = Math.min(randomBetween(RUN_DAMAGE), Math.max(0, health - 1));
    message = `The guard hurt you as you ran, but you escaped with $${money}!`;
  }

  p.balance = (Number(p.balance) || 0) + money;
  p.health = Math.max(0, health - damage);
  if (stolenWeapon) {
    p.inventory = Array.isArray(p.inventory) ? p.inventory : [];
    p.inventory.push(stolenWeapon);
  }

  const died = p.health <= 0;
  if (died) {
    p.dead = true;
    p.displayName = null;
    p.displayNameLower = null;
  }

  return { money, stolenWeapon, damage, failed, died, message: message + pending.extraMessage };
}

// Settles a saved decision exactly once. Does nothing if it was already settled.
async function settle(db, email, decisionId, choice, socket, deps) {
  const { io, onlineSockets, removeFromOnlineList } = deps;
  const docRef = db.collection('players').doc(email);

  const settled = await db.runTransaction(async (transaction) => {
    const snap = await transaction.get(docRef);
    if (!snap.exists) return null;
    const p = snap.data();
    const pending = p.pendingOpDecision;
    if (!pending || pending.id !== decisionId) return null;

    delete p.pendingOpDecision;

    // Killed (and maybe already a new character) since the op: reward is void.
    if (p.dead || p.displayName !== pending.displayName) {
      transaction.set(docRef, p);
      return null;
    }

    const result = applyChoice(p, pending, choice);
    transaction.set(docRef, p);
    return { p, pending, result };
  });

  if (!settled) return;
  const { p, pending, result } = settled;

  // The player may have reconnected on a new socket since the op started.
  const target = onlineSockets.get(pending.displayName) || socket;

  target.emit('operation-result', {
    operation: pending.operation,
    money: result.money,
    rawDamage: pending.rawDamage + result.damage,
    actualDamage: pending.actualDamage + result.damage,
    totalDefense: pending.totalDefense,
    message: result.message,
    isCaught: false,
    failed: result.failed,
    prisonEndTime: p.prisonEndTime || 0,
    stolenWeapon: result.stolenWeapon,
    epinephrine: null,
    bpc157: null,
    bulletsStolen: pending.bulletsStolen,
    requiresDecision: false,
    decisionPrompt: null,
  });
  target.emit('update-stats', prepareForClient(p));

  if (result.money > 0) {
    // logTransaction adds the amount itself, so give it the balance from before.
    await logTransaction(target, result.money, pending.operation, { ...p, balance: p.balance - result.money }, docRef);
  }

  if (result.died) {
    removeFromOnlineList(pending.displayName);
    await markPlayerAsDead(db, p, email, pending.displayName, io);
    target.emit('player-died');
  }
}

// Starts the countdown. Call after the op (with its pendingOpDecision) is saved.
function startGuardDecision(db, socket, email, pending, deps) {
  const previous = waiting.get(email);
  if (previous) clearTimeout(previous.timeoutId);

  const entry = { id: pending.id, busy: false };
  entry.timeoutId = setTimeout(async () => {
    if (waiting.get(email) === entry) waiting.delete(email);
    try {
      await settle(db, email, pending.id, 'run', socket, deps);
    } catch (err) {
      // Still saved on the player: settled on their next login or op.
      console.error('[GUARD] Timed-out decision failed:', err);
    }
  }, DECISION_MS + DECISION_GRACE_MS);
  waiting.set(email, entry);
}

// The player tapped Fight or Run.
async function handleGuardDecision(db, socket, data, deps) {
  const email = socket.data.email;
  const entry = email && waiting.get(email);
  const choice = data?.choice;
  if (!entry || entry.busy || data?.decisionId !== entry.id) return;
  if (choice !== 'fight' && choice !== 'run') return;

  entry.busy = true;
  try {
    await settle(db, email, entry.id, choice, socket, deps);
    clearTimeout(entry.timeoutId);
    if (waiting.get(email) === entry) waiting.delete(email);
  } catch (err) {
    // The countdown is still running and will settle it as Run.
    entry.busy = false;
    console.error('[GUARD] Decision failed:', err);
  }
}

// Settles a decision left behind by a server restart (counts as Run).
async function recoverGuardDecision(db, socket, email, playerData, deps) {
  const pending = playerData?.pendingOpDecision;
  if (!pending || waiting.has(email)) return;
  await settle(db, email, pending.id, 'run', socket, deps);
}

module.exports = {
  DECISION_MS,
  DECISION_OPTIONS,
  isLowRank,
  getFightChance,
  getRunChance,
  createPendingDecision,
  startGuardDecision,
  handleGuardDecision,
  recoverGuardDecision,
};
