// bunker.js
/**
 * The bunker: money and items in it survive the player's death.
 *
 * Player doc: bunker { balance, limitUpgrades, slots, items: [] }, or nothing until it is set up.
 * - Setting it up costs BUNKER_COST and comes with one square.
 * - It holds up to BUNKER_MAX_BALANCE, and one weapon or piece of armor per square.
 * - Every limit upgrade costs BUNKER_LIMIT_COST and adds BUNKER_LIMIT_STEP to that.
 * - Every further square costs BUNKER_SLOT_COST, up to BUNKER_MAX_SLOTS.
 * respawn.js keeps the bunker, so the next character has it with everything in it.
 *
 * Every change is one transaction, so nothing can be in two places or get lost.
 */

const { logTransaction, prepareForClient, getAvailableBalance, frozenMoneyNote, isItemFrozen } = require('./utils.js');

// The app shows these too: if you change them, also update bunker_screen.dart.
const BUNKER_COST = 120000;
const BUNKER_MAX_BALANCE = 100000; // before any limit upgrades
const BUNKER_LIMIT_COST = 120000;
const BUNKER_LIMIT_STEP = 100000;
const BUNKER_MAX_LIMIT_UPGRADES = 4; // so at most $500,000
const BUNKER_SLOT_COST = 100000;
const BUNKER_MAX_SLOTS = 12;
const BUNKER_ITEM_TYPES = ['weapon', 'headwear', 'armor', 'footwear']; // no vehicles for now

class BunkerError extends Error {}

const money = (amount) => `$${amount.toLocaleString('en-US')}`;

function checkAmount(amount) {
  if (!Number.isSafeInteger(amount) || amount < 1) throw new BunkerError('Enter a whole dollar amount of at least $1.');
}

function checkCanPay(p, amount) {
  // Frozen crime money can't be spent or hidden here
  if (getAvailableBalance(p) < amount) throw new BunkerError(`You don't have enough money${frozenMoneyNote(p, amount)}.`);
}

function getBunker(p) {
  if (!p.bunker) throw new BunkerError('You need to set up a bunker first.');
  return { balance: 0, limitUpgrades: 0, slots: 1, ...p.bunker, items: [...(p.bunker.items || [])] };
}

const depositLimit = (bunker) => BUNKER_MAX_BALANCE + bunker.limitUpgrades * BUNKER_LIMIT_STEP;

// Runs change(p) on the player in a transaction and saves what it returns:
// { update, message, amount, description }. amount and description are for the
// transaction history, when the player's own balance changes.
async function changeBunker(db, socket, email, change) {
  const playerRef = db.collection('players').doc(email);
  return db.runTransaction(async (t) => {
    const doc = await t.get(playerRef);
    if (!doc.exists) throw new BunkerError('Your player profile was not found.');
    const p = doc.data();
    // Dead players, and new characters without a name, can't use it
    if (p.dead || (p.health ?? 100) <= 0 || !p.displayName) throw new BunkerError('You cannot do that right now.');

    const { update, message, amount, description } = change(p);
    if (amount) {
      await logTransaction(socket, amount, description, p, playerRef, t);
      update.balance = (p.balance || 0) + amount;
    }
    t.update(playerRef, update);
    return { player: { ...p, ...update }, message, amount, description };
  });
}

// ==================== ACTIONS ====================
const setUpBunker = () => (p) => {
  if (p.bunker) throw new BunkerError('You already have a bunker.');
  checkCanPay(p, BUNKER_COST);
  return {
    update: { bunker: { balance: 0, limitUpgrades: 0, slots: 1, items: [] } },
    message: 'Your bunker is ready.',
    amount: -BUNKER_COST,
    description: 'Bunker Set Up',
  };
};

const depositMoney = ({ amount }) => (p) => {
  const bunker = getBunker(p);
  checkAmount(amount);
  const limit = depositLimit(bunker);
  if (bunker.balance + amount > limit) {
    throw new BunkerError(`Your bunker holds up to ${money(limit)}. There is room for ${money(Math.max(0, limit - bunker.balance))} more.`);
  }
  checkCanPay(p, amount);
  bunker.balance += amount;
  return { update: { bunker }, message: `Deposited ${money(amount)} into your bunker.`, amount: -amount, description: 'Bunker Deposit' };
};

const withdrawMoney = ({ amount }) => (p) => {
  const bunker = getBunker(p);
  checkAmount(amount);
  if (bunker.balance < amount) throw new BunkerError("Your bunker doesn't have that much money.");
  bunker.balance -= amount;
  return { update: { bunker }, message: `Withdrew ${money(amount)} from your bunker.`, amount, description: 'Bunker Withdrawal' };
};

// upgrades: how many the player saw they had, so tapping twice can't buy two
const raiseLimit = ({ upgrades }) => (p) => {
  const bunker = getBunker(p);
  if (upgrades !== bunker.limitUpgrades) throw new BunkerError('Your deposit limit has already been increased.');
  if (bunker.limitUpgrades >= BUNKER_MAX_LIMIT_UPGRADES) throw new BunkerError('Your deposit limit cannot be increased any further.');
  checkCanPay(p, BUNKER_LIMIT_COST);
  bunker.limitUpgrades += 1;
  return {
    update: { bunker },
    message: `Your bunker now holds up to ${money(depositLimit(bunker))}.`,
    amount: -BUNKER_LIMIT_COST,
    description: 'Bunker Limit Increased',
  };
};

// slots: how many squares the player saw, so tapping twice can't buy two
const unlockSlot = ({ slots }) => (p) => {
  const bunker = getBunker(p);
  if (slots !== bunker.slots) throw new BunkerError('That square is already unlocked.');
  if (bunker.slots >= BUNKER_MAX_SLOTS) throw new BunkerError('Every square is already unlocked.');
  checkCanPay(p, BUNKER_SLOT_COST);
  bunker.slots += 1;
  return { update: { bunker }, message: 'Square unlocked.', amount: -BUNKER_SLOT_COST, description: 'Bunker Square Unlocked' };
};

// The app's item only says which one of the player's own items to store.
const storeItem = ({ item: wanted }) => (p) => {
  const bunker = getBunker(p);
  if (!BUNKER_ITEM_TYPES.includes(wanted?.type)) throw new BunkerError('Only weapons and armor can be stored in the bunker.');
  if (bunker.items.length >= bunker.slots) throw new BunkerError('There is no empty square in your bunker.');

  const inventory = [...(p.inventory || [])];
  const isWanted = (i) => ['name', 'type', 'power', 'defense', 'armorHealth'].every((key) => i?.[key] === wanted[key]);
  const index = inventory.findIndex((i) => isWanted(i) && !isItemFrozen(i));
  if (index === -1) {
    throw new BunkerError(inventory.some(isWanted)
      ? 'You cannot store an item stolen from a recent crime yet.'
      : 'That item is no longer in your inventory.');
  }
  const [{ frozenUntil, ...item }] = inventory.splice(index, 1); // an old freeze is over by now
  bunker.items.push(item);
  return { update: { bunker, inventory }, message: `${item.name} is now in your bunker.` };
};

const takeItem = ({ index, name }) => (p) => {
  const bunker = getBunker(p);
  if (!Number.isInteger(index) || !bunker.items[index] || bunker.items[index].name !== name) {
    throw new BunkerError('That item is no longer in your bunker.');
  }
  const [item] = bunker.items.splice(index, 1);
  return { update: { bunker, inventory: [...(p.inventory || []), item] }, message: `${item.name} is back in your inventory.` };
};

const ACTIONS = {
  setup: setUpBunker,
  deposit: depositMoney,
  withdraw: withdrawMoney,
  'raise-limit': raiseLimit,
  unlock: unlockSlot,
  store: storeItem,
  take: takeItem,
};

function registerBunkerHandlers(socket, { db }) {
  for (const [action, makeChange] of Object.entries(ACTIONS)) {
    socket.on(`bunker-${action}`, async (data) => {
      const email = socket.data.email;
      if (!email) return;
      try {
        const r = await changeBunker(db, socket, email, makeChange(data || {}));
        socket.emit('update-stats', prepareForClient(r.player));
        if (r.amount) {
          socket.emit('new-transaction', {
            amount: r.amount,
            description: r.description,
            balanceAfter: Math.round(r.player.balance),
            timestamp: Date.now(),
          });
        }
        socket.emit('bunker-result', { action, success: true, message: r.message });
      } catch (err) {
        if (!(err instanceof BunkerError)) console.error(`[BUNKER] ${action} failed:`, err);
        socket.emit('bunker-result', {
          action,
          success: false,
          message: err instanceof BunkerError ? err.message : 'Something went wrong. Please try again.',
        });
      }
    });
  }
}

module.exports = { registerBunkerHandlers, BUNKER_COST, BUNKER_MAX_BALANCE, BUNKER_SLOT_COST, BUNKER_MAX_SLOTS };
