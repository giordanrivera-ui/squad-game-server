const crypto = require('crypto');
const { logTransaction, prepareForClient, RANK, getRankIndex, addExperienceAndGrantPoints } = require('./utils');
const { markPlayerAsDead } = require('./combat.js');
const { weaponTemplates } = require('./weapons.js');
const { vehicleTemplates } = require('./vehicles.js');
const { applySuccessLoot } = require('./operations_success_loot');
const { calculateBulletSteal } = require('./operations_bullets');
const { handleBrokenBone } = require('./operations_broken_bones');
const { wearArmor, destroyedArmorText } = require('./armor_health');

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

// ==================== MOTORBIKE SETTINGS (adjust these) ====================
// When the player notices a motorbike during "Attack military barracks", they
// pick Search or Steal.
//   Search: the op's normal cash, XP, weapon chance and bullets, but no damage.
//   Steal:  works = the motorbike, normal XP and a little cash.
//           fails = no cash, little XP, normal damage and broken bone chance.
const MOTORBIKE = 'Motorcycle';   // name in vehicles.js, and of the app's image
// Chance (0-1) to steal it, by rank. The first row the player reaches is used.
const STEAL_BIKE_CHANCE = [
  { fromRank: 'General', chance: 0.50 },
  { fromRank: 'First Lieutenant', chance: 0.40 },
  { fromRank: 'Corporal', chance: 0.30 },
  { fromRank: 'Beggar', chance: 0.20 },
];
const STEAL_BIKE_MONEY = [20, 50];
const STEAL_BIKE_FAIL_EXP = 5;

// ==================== COUNTDOWN ====================
// How long the player has to choose. No answer counts as Run (or Search).
const DECISION_MS = 10000;
// Extra time for a last-second answer to arrive over a slow connection.
const DECISION_GRACE_MS = 1500;

// The two choices for each kind of decision. fallback = used when time runs out.
// The app picks each button's icon and color from its id.
const DECISIONS = {
  guard: {
    fallback: 'run',
    options: [
      { id: 'fight', label: 'Fight', detail: "Take his gun, or get shot and lose the cash" },
      { id: 'run', label: 'Run', detail: "Keep the cash, but you might get hurt" },
    ],
  },
  motorbike: {
    fallback: 'search',
    options: [
      { id: 'search', label: 'Search the Motorbike compartments', detail: "Take what you find and leave unharmed" },
      { id: 'steal', label: 'Steal the Motorbike', detail: "Ride off with it, but the noise could get you hurt" },
    ],
  },
};
const decisionFor = pending => DECISIONS[pending.type] || DECISIONS.guard;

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

function getStealBikeChance(experience) {
  const rank = getRankIndex(experience);
  return STEAL_BIKE_CHANCE.find(row => rank >= RANK[row.fromRank]).chance;
}

// Motorbike version of createPendingDecision. Everything the op would have given
// (or cost) waits here until the player chooses.
function createMotorbikeDecision(operation, level, displayName, outcome) {
  return {
    id: crypto.randomUUID(),
    type: 'motorbike',
    operation,
    level,
    displayName,
    money: outcome.money,
    expGain: outcome.expGain,
    extraMessage: outcome.message,   // recovery text for an older broken bone, if any
    rawDamage: outcome.rawDamage,
    actualDamage: outcome.actualDamage,
    totalDefense: outcome.totalDefense,
  };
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

// Takes health off the player, and marks them dead at 0. Returns true if they died.
function takeDamage(p, damage) {
  p.health = Math.max(0, (Number(p.health) || 0) - damage);
  if (p.health > 0) return false;
  p.dead = true;
  p.displayName = null;
  p.displayNameLower = null;
  return true;
}

// Applies Search / Steal to the player object `p` and returns what happened.
async function applyMotorbikeChoice(p, pending, choice, docRef) {
  const result = {
    money: 0, stolenWeapon: null, stolenVehicle: null, bulletsStolen: 0,
    rawDamage: 0, actualDamage: 0, totalDefense: 0, failed: false, died: false, message: '',
  };
  let expGain = pending.expGain;
  p.inventory = Array.isArray(p.inventory) ? p.inventory : [];

  if (choice !== 'steal') {
    result.money = pending.money;
    const loot = applySuccessLoot(p, pending.operation, p.experience,
      `You searched the motorbike's compartments and got $${result.money}!`);
    result.message = loot.message;
    result.stolenWeapon = loot.stolenWeapon;
    result.thanksToMarksmanship = loot.thanksToMarksmanship;
    result.bulletsStolen = calculateBulletSteal(pending.level, '').bulletsStolen;
    if (result.stolenWeapon) p.inventory.push(result.stolenWeapon);
    p.bullets = (p.bullets || 0) + result.bulletsStolen;
  } else if (Math.random() < getStealBikeChance(p.experience)) {
    result.money = randomBetween(STEAL_BIKE_MONEY);
    // Same shape as a motorbike bought in the store
    const bike = vehicleTemplates.find(v => v.name === MOTORBIKE);
    result.stolenVehicle = { ...bike, health: 100, type: 'vehicle' };
    p.inventory.push(result.stolenVehicle);
    result.message = `You rode off on the motorbike and escaped with $${result.money}!`;
  } else {
    expGain = STEAL_BIKE_FAIL_EXP;
    result.failed = true;
    result.message = 'The noise of the motorbike drew the attention of a guard. You had to bail on the operation.';
    result.rawDamage = pending.rawDamage;
    result.actualDamage = pending.actualDamage;
    result.totalDefense = pending.totalDefense;
    result.message += destroyedArmorText(wearArmor(p));
    // An older broken bone was already dealt with when the op started
    if (!p.hasBrokenBone) {
      const bone = handleBrokenBone(p, pending.level, '');
      result.message += bone.message;
      if (p.hasBrokenBone) p.lastMidLevelOp = bone.normalCooldownStartTime;
    }
  }

  result.message += pending.extraMessage;
  p.balance = (Number(p.balance) || 0) + result.money;
  await addExperienceAndGrantPoints(docRef, p, expGain);
  result.died = takeDamage(p, result.actualDamage);
  return result;
}

// Applies Fight / Run to the player object `p` and returns what happened.
function applyGuardChoice(p, pending, choice) {
  const gun = weaponTemplates.find(w => w.name === pending.guardGun);
  const health = Number(p.health) || 0;
  let money = pending.money;
  let stolenWeapon = null;
  let damage = 0;
  let failed = false;
  let thanksToMarksmanship = null;
  let message;

  if (choice === 'fight') {
    const fightChance = power => getFightChance(power, pending.guardGun, pending.lowRank);
    const roll = Math.random();
    if (roll < fightChance(p.overallPower)) {
      // The same roll would have lost with only the weapon's own power
      if (roll >= fightChance(p.weapon?.power)) thanksToMarksmanship = 'fight';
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
  if (stolenWeapon) {
    p.inventory = Array.isArray(p.inventory) ? p.inventory : [];
    p.inventory.push(stolenWeapon);
  }

  return {
    money,
    stolenWeapon,
    stolenVehicle: null,
    bulletsStolen: pending.bulletsStolen,
    rawDamage: pending.rawDamage + damage,
    actualDamage: pending.actualDamage + damage,
    totalDefense: pending.totalDefense,
    failed,
    thanksToMarksmanship,
    died: takeDamage(p, damage),
    message: message + pending.extraMessage,
  };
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

    const result = pending.type === 'motorbike'
      ? await applyMotorbikeChoice(p, pending, choice, docRef)
      : applyGuardChoice(p, pending, choice);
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
    rawDamage: result.rawDamage,
    actualDamage: result.actualDamage,
    totalDefense: result.totalDefense,
    message: result.message,
    isCaught: false,
    failed: result.failed,
    thanksToMarksmanship: result.thanksToMarksmanship || null,
    prisonEndTime: p.prisonEndTime || 0,
    stolenWeapon: result.stolenWeapon,
    stolenVehicle: result.stolenVehicle,
    epinephrine: null,
    bpc157: null,
    bulletsStolen: result.bulletsStolen,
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

  const { fallback, options } = decisionFor(pending);
  const entry = { id: pending.id, busy: false, choices: options.map(o => o.id) };
  entry.timeoutId = setTimeout(async () => {
    if (waiting.get(email) === entry) waiting.delete(email);
    try {
      await settle(db, email, pending.id, fallback, socket, deps);
    } catch (err) {
      // Still saved on the player: settled on their next login or op.
      console.error('[GUARD] Timed-out decision failed:', err);
    }
  }, DECISION_MS + DECISION_GRACE_MS);
  waiting.set(email, entry);
}

// The player tapped one of the two choices.
async function handleGuardDecision(db, socket, data, deps) {
  const email = socket.data.email;
  const entry = email && waiting.get(email);
  const choice = data?.choice;
  if (!entry || entry.busy || data?.decisionId !== entry.id) return;
  if (!entry.choices.includes(choice)) return;

  entry.busy = true;
  try {
    await settle(db, email, entry.id, choice, socket, deps);
    clearTimeout(entry.timeoutId);
    if (waiting.get(email) === entry) waiting.delete(email);
  } catch (err) {
    // The countdown is still running and will settle it as Run (or Search).
    entry.busy = false;
    console.error('[GUARD] Decision failed:', err);
  }
}

// Settles a decision left behind by a server restart (counts as Run or Search).
async function recoverGuardDecision(db, socket, email, playerData, deps) {
  const pending = playerData?.pendingOpDecision;
  if (!pending || waiting.has(email)) return;
  await settle(db, email, pending.id, decisionFor(pending).fallback, socket, deps);
}

module.exports = {
  DECISION_MS,
  MOTORBIKE,
  decisionFor,
  isLowRank,
  getFightChance,
  getRunChance,
  getStealBikeChance,
  createPendingDecision,
  createMotorbikeDecision,
  startGuardDecision,
  handleGuardDecision,
  recoverGuardDecision,
  takeDamage,
};
