const { isDeepStrictEqual } = require('util');
const admin = require('firebase-admin');
const { calculateNetWorth } = require('./netWorth');
const { getCurrentPeriodPropertyIncome, billFromIncome } = require('./properties/PropertyTaxCalculator');

function getAvailableBalance(player) {
  if (!player) return 0;

  const now = Date.now();

  // Auto-clean expired freeze data from the local object
  if (player.crimeFreezeUntil && player.crimeFreezeUntil <= now) {
    delete player.crimeFreezeUntil;
    delete player.frozenCrimeMoney;
  }

  // Freeze is still active
  if (player.crimeFreezeUntil && player.crimeFreezeUntil > now) {
    const frozen = player.frozenCrimeMoney || 0;
    return Math.max(0, (player.balance || 0) - frozen);
  }

  return player.balance || 0;
}

// Added to a "not enough money" message when the player has the money but part of it
// is frozen (a witness can still take it back). Otherwise empty.
function frozenMoneyNote(player, cost) {
  return (player?.balance || 0) >= cost && getAvailableBalance(player) < cost
    ? ' (some of your money is temporarily frozen)'
    : '';
}

/**
 * Centralized transaction logger.
 * 
 * @param {object} socket
 * @param {number} amount
 * @param {string} description
 * @param {object} playerData   – pre-mutation snapshot (used to compute balanceAfter)
 * @param {FirebaseFirestore.DocumentReference} docRef
 * @param {FirebaseFirestore.Transaction} [transaction=null]
 *        Optional. When provided the log document is written *inside* this
 *        transaction (atomic with the caller’s changes). In that case the
 *        socket emit is deliberately skipped – the caller must emit after
 *        the outer transaction has successfully committed (safe under retries).
 */
// playerData.balance must be the balance BEFORE this change: the amount is added here.
async function logTransaction(socket, amount, description, playerData, docRef, transaction = null) {
  if (!socket || typeof amount !== 'number' || !playerData || !docRef) {
    console.warn('[TX] Invalid logTransaction call - missing params');
    return;
  }

  const currentBalance = playerData.balance || 0;
  const newBalance = currentBalance + amount;

  const txData = {
    amount: amount,
    description: description,
    balanceAfter: Math.round(newBalance),
    timestamp: admin.firestore.FieldValue.serverTimestamp()
  };

  if (!transaction) {
    const payload = {
      amount: amount,
      description: description,
      balanceAfter: Math.round(newBalance)
    };
    if (hasAdvancedBookkeeping(playerData)) {
      payload.timestamp = Date.now();
    }
    socket.emit('new-transaction', payload);
  }

  try {
    if (transaction) {
      const txRef = docRef.collection('transactions').doc();
      transaction.set(txRef, txData);
    } else {
      await docRef.collection('transactions').add(txData);
    }
    console.log(`[TX SAVED] ${description} | $${amount} → Balance: $${newBalance}`);
  } catch (err) {
    console.error('[TX ERROR] Failed to save transaction:', err);
  }
}

// ==================== RANK SYSTEM ====================
// The ONE place rank XP boundaries are defined. Everything else (prison
// chance, loot, Rob a bank payouts, combat, the app's rank display) reads
// ranks from here, so changing a boundary below changes it everywhere.
// A player is in the first rank whose maxExp is >= their experience.
// Comments: XP range of the rank | XP earned in this rank to rank up | total XP for the next rank.
// (Update the comments if you change a maxExp.)
const RANK_THRESHOLDS = [
  { maxExp: 59, title: 'Beggar' },                  //      0 – 59      |    60 XP to rank up | Thug at 60
  { maxExp: 564, title: 'Thug' },                   //     60 – 564     |   505 XP to rank up | Recruit at 565
  { maxExp: 1364, title: 'Recruit' },               //    565 – 1,364   |   800 XP to rank up | Private at 1,365
  { maxExp: 2414, title: 'Private' },               //  1,365 – 2,414   | 1,050 XP to rank up | Private First Class at 2,415
  { maxExp: 3714, title: 'Private First Class' },   //  2,415 – 3,714   | 1,300 XP to rank up | Corporal at 3,715
  { maxExp: 5214, title: 'Corporal' },              //  3,715 – 5,214   | 1,500 XP to rank up | Sergeant at 5,215
  { maxExp: 7064, title: 'Sergeant' },              //  5,215 – 7,064   | 1,850 XP to rank up | Sergeant First Class at 7,065
  { maxExp: 9264, title: 'Sergeant First Class' },  //  7,065 – 9,264   | 2,200 XP to rank up | Warrant Officer at 9,265
  { maxExp: 11699, title: 'Warrant Officer' },      //  9,265 – 11,699  | 2,435 XP to rank up | First Lieutenant at 11,700
  { maxExp: 14864, title: 'First Lieutenant' },     // 11,700 – 14,864  | 3,165 XP to rank up | Captain at 14,865
  { maxExp: 18954, title: 'Captain' },              // 14,865 – 18,954  | 4,090 XP to rank up | Major at 18,955
  { maxExp: 24494, title: 'Major' },                // 18,955 – 24,494  | 5,540 XP to rank up | Lieutenant Colonel at 24,495
  { maxExp: 31054, title: 'Lieutenant Colonel' },   // 24,495 – 31,054  | 6,560 XP to rank up | Colonel at 31,055
  { maxExp: 38564, title: 'Colonel' },              // 31,055 – 38,564  | 7,510 XP to rank up | General at 38,565
  { maxExp: 47054, title: 'General' },              // 38,565 – 47,054  | 8,490 XP to rank up | General of the Army at 47,055
  { maxExp: 57014, title: 'General of the Army' },  // 47,055 – 56,714  | 9,960 XP to rank up | Supreme Commander at 56,715
  { maxExp: Infinity, title: 'Supreme Commander' }  // 56,715 and up    | top rank
];

// Rank position by title, e.g. RANK['Corporal'] === 5. Use it to write
// rules like "Corporal and above" without any XP numbers.
const RANK = Object.freeze(Object.fromEntries(RANK_THRESHOLDS.map(({ title }, i) => [title, i])));
const RANK_COUNT = RANK_THRESHOLDS.length;

// Rank position (0 = Beggar ... RANK_COUNT - 1 = Supreme Commander).
function getRankIndex(exp) {
  const e = Number(exp) || 0;
  for (let i = 0; i < RANK_COUNT; i++) {
    if (e <= RANK_THRESHOLDS[i].maxExp) return i;
  }
  return RANK_COUNT - 1;
}

function getRankTitle(exp) {
  return RANK_THRESHOLDS[getRankIndex(exp)].title;
}

// Checks a table keyed by rank title (one row per rank). Call it once when a
// module loads: it throws if a rank is missing or a title is misspelled, so
// a table can never silently fall out of step with RANK_THRESHOLDS.
function checkRankTable(table, label = 'rank table') {
  const titles = RANK_THRESHOLDS.map(r => r.title);
  const missing = titles.filter(t => !(t in table));
  const unknown = Object.keys(table).filter(t => !titles.includes(t));
  if (missing.length || unknown.length) {
    throw new Error(`${label}: missing ranks [${missing.join(', ')}], unknown ranks [${unknown.join(', ')}]`);
  }
  return table;
}

// The row of a rank-keyed table for a player with this much experience.
function rowForRank(exp, table) {
  return table[getRankTitle(exp)];
}

// The rank table in a form the app can use (sent to the client).
function getRankTableForClient() {
  return RANK_THRESHOLDS.map(({ maxExp, title }, i) => ({
    title,
    minExp: i === 0 ? 0 : RANK_THRESHOLDS[i - 1].maxExp + 1,
    maxExp: Number.isFinite(maxExp) ? maxExp : null // null = no upper limit
  }));
}

async function addExperienceAndGrantPoints(docRef, playerData, amount, { onlineSockets } = {}) {
  const oldExp = playerData.experience || 0;
  playerData.experience = oldExp + amount;

  const oldRank = getRankTitle(oldExp);
  const newRank = getRankTitle(playerData.experience);

  if (newRank !== oldRank && playerData.experience > oldExp) {
    if (playerData.unallocatedAttributePoints === undefined) playerData.unallocatedAttributePoints = 0;
    playerData.unallocatedAttributePoints += 3;
    console.log(`[SERVER] Rank-up: ${oldRank} → ${newRank} | +3 points (total: ${playerData.unallocatedAttributePoints})`);

    if (playerData.activeSpecialOperationParty && onlineSockets) {
      // Optional: sync party rank if you have the function
      // syncPartyMemberRank(...) 
    }
  }

  playerData.rank = newRank;

  return playerData;
}

function cleanupExpiredCrimeFreeze(player) {
  if (!player) return false;

  const now = Date.now();

  if (player.crimeFreezeUntil && player.crimeFreezeUntil <= now) {
    delete player.crimeFreezeUntil;
    delete player.frozenCrimeMoney;
    return true;
  }

  return false;
}

// Stolen from a recent crime: a witness may still take it back, so it can't be
// equipped, handed to a crew or sold yet.
function isItemFrozen(item, now = Date.now()) {
  return Boolean(item?.frozenUntil) && item.frozenUntil > now;
}

// The fields that differ between two versions of a player, for update(). Saving only
// these can't undo what another action (like moving a vehicle to the taxi fleet)
// saved in the meantime. Saving a whole player outside a transaction can.
function changedFields(before, after) {
  const changes = {};
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (after[key] === undefined) {
      if (before[key] !== undefined) changes[key] = admin.firestore.FieldValue.delete();
    } else if (!isDeepStrictEqual(before[key], after[key])) {
      changes[key] = after[key];
    }
  }
  return changes;
}

async function clearCrimeFreezeForPlayer(db, identifier, isEmail = false) {
  if (!identifier) return;

  try {
    let playerRef;
    let resolvedDisplayName = identifier;

    if (isEmail) {
      playerRef = db.collection('players').doc(identifier);
    } else {
      const query = await db.collection('players')
        .where('displayName', '==', identifier)
        .limit(1)
        .get();

      if (query.empty) return;
      playerRef = query.docs[0].ref;
      resolvedDisplayName = identifier;
    }

    // In a transaction, so it can't put back an item that is moved at the same moment
    await db.runTransaction(async (t) => {
      const snap = await t.get(playerRef);
      if (!snap.exists) return;
      const { inventory } = snap.data();
      const update = {
        frozenCrimeMoney: admin.firestore.FieldValue.delete(),
        crimeFreezeUntil: admin.firestore.FieldValue.delete()
      };
      if (Array.isArray(inventory) && inventory.some(item => item.frozenUntil)) {
        update.inventory = inventory.map(({ frozenUntil, ...cleanItem }) => cleanItem);
      }
      t.update(playerRef, update);
    });

    console.log(`[CRIME FREEZE] Cleared frozen loot for ${resolvedDisplayName}`);
  } catch (err) {
    console.error(`[CRIME FREEZE] Failed to clear freeze for ${identifier}:`, err);
  }
}

// ==================== BOOKKEEPING HELPERS ====================
function hasBookkeeping(player) {
  if (!player || !Array.isArray(player.completedCourses)) return false;
  const now = Date.now();
  return player.completedCourses.some(c => 
    c.id === "bookkeeping" && (c.completionTime ?? 0) <= now
  );
}

function hasAdvancedBookkeeping(player) {
  if (!player || !Array.isArray(player.completedCourses)) return false;
  const now = Date.now();
  return player.completedCourses.some(c => 
    c.id === "advanced-bookkeeping" && (c.completionTime ?? 0) <= now
  );
}

// ==================== FLEET SIZE HELPER ====================
function getMaxFleetSize(player) {
  if (!player || !Array.isArray(player.completedCourses)) {
    return 6; // DEFAULT_FLEET_SIZE
  }
  const now = Date.now();
  const completed = player.completedCourses;

  const hasAdvanced = completed.some(
    c => c.id === 'advanced-fleet-expansion' && (c.completionTime ?? 0) <= now
  );
  if (hasAdvanced) return 12;

  const hasBasic = completed.some(
    c => c.id === 'fleet-expansion' && (c.completionTime ?? 0) <= now
  );
  if (hasBasic) return 10;

  return 6;
}


function prepareForClient(player) {
  if (!player || typeof player !== 'object') return player;
  const prepared = { ...player }; // temporary shallow copy, discarded after emit

  if (hasAdvancedBookkeeping(player)) {
    prepared.netWorth = calculateNetWorth(player);
    const income = getCurrentPeriodPropertyIncome(player);
    prepared.expectedCurrentPeriodTax = billFromIncome(income);
  } else {
    delete prepared.netWorth;
    delete prepared.expectedCurrentPeriodTax;
  }

  // Only the server needs these records, and they are far bigger than the rest
  // of the player. Must come after the expected tax above, which is based on them.
  delete prepared.propertyIncomeTicks;

  return prepared;
}

module.exports = { 
  logTransaction, 
  getRankTitle,
  RANK_THRESHOLDS,
  RANK,
  RANK_COUNT,
  getRankIndex,
  checkRankTable,
  rowForRank,
  getRankTableForClient,
  addExperienceAndGrantPoints,
  getAvailableBalance,
  cleanupExpiredCrimeFreeze,
  clearCrimeFreezeForPlayer,
  changedFields,
  frozenMoneyNote,
  hasBookkeeping,
  hasAdvancedBookkeeping,
  getMaxFleetSize,
  prepareForClient,
  isItemFrozen,
};