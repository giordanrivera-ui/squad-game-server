/**
 * PropertyService – database mutations + passive income scheduler
 * with Property Tax integration.
 *
 * Server-authoritative display:
 * Every update-stats payload now includes nextPropertyPayouts
 * computed by getNextPayouts. The client must display these
 * numbers and must not recalculate income.
 *
 * Also includes availableBalance (respects crime freeze) on every
 * update-stats so the client can correctly enable/disable buy buttons.
 *
 * Live estate updates:
 * restampPlayerEstateRates also emits a lightweight property-payouts-updated
 * event so the Properties screen can update instantly when a course finishes.
 */

const admin = require('firebase-admin');
const { DateTime } = require('luxon');
const {
  getAvailableBalance,
  cleanupExpiredCrimeFreeze,
  hasBookkeeping,
  hasAdvancedBookkeeping,
  prepareForClient
} = require('../utils');
const {
  PROPERTY_INCOME_BATCH_WINDOW_MS,
  ADVANCED_PROPERTY_HISTORY_CAP,
  CLAIM_INTERVAL_MS
} = require('./constants');
const {
  getProperty,
  getUpgradeCost,
  getRateStamp,
  calculateClaimAward,
  settleOverdueForProperty,
  getEarliestNextClaimTime,
  validateBuyProperty,
  validateBuyUpgrade,
  getNextPayouts
} = require('./PropertyCalculator');
const {
  applyTaxRebuild,
  incomeCapTime,
  buildPaymentUpdates,
  bornFrozenLastClaim
} = require('./propertyTaxIntegration');
const { getNextPropertyTaxBillAt, getCurrentPeriodPropertyIncome, activeFreezeAt, unpaidBillDeadline } = require('./PropertyTaxCalculator');


function withEstateRates(player, now = Date.now()) {
  const claims = Array.isArray(player.propertyClaims) ? player.propertyClaims : [];
  const owned = Array.isArray(player.ownedProperties) ? player.ownedProperties : [];
  const ownedUpgrades = player.ownedUpgrades || {};
  let changed = false;

  const next = claims.map(claim => {
    if (!owned.includes(claim.name)) return claim;

    const lastClaim = claim.lastClaim || 0;
    if (now - lastClaim >= CLAIM_INTERVAL_MS) return claim;

    const stamp = getRateStamp(claim.name, ownedUpgrades[claim.name] || [], player, now);

    let rateHistory = Array.isArray(claim.rateHistory) ? [...claim.rateHistory] : [];
    if (rateHistory.length === 0) {
      rateHistory = [{ at: lastClaim, rateRaw: claim.rateRaw ?? stamp.rateRaw }];
    }

    const lastEntry = rateHistory[rateHistory.length - 1];
    if (lastEntry.rateRaw !== stamp.rateRaw) {
      rateHistory.push({ at: now, rateRaw: stamp.rateRaw });
      changed = true;
    }

    if (claim.rate !== stamp.rate || claim.rateRaw !== stamp.rateRaw) {
      changed = true;
    }

    return {
      ...claim,
      rate: stamp.rate,
      rateRaw: stamp.rateRaw,
      rateHistory
    };
  });

  return { claims: next, changed };
}

// ─── Scheduler state ─────────────────────────────────────────────────
const pending = new Map();
const processing = new Set();
let timer = null;
let deps = null;

// Rate limiting for client-triggered actions (in-memory only)
const propertyRateLimits = new Map(); // email -> { buy: ts, upgrade: ts, tax: ts }

function isRateLimited(email, action, cooldownMs) {
  if (!email) return false;
  const now = Date.now();
  const entry = propertyRateLimits.get(email) || {};
  const last = entry[action] || 0;
  if (now - last < cooldownMs) return true;
  entry[action] = now;
  propertyRateLimits.set(email, entry);
  return false;
}

// Periodic cleanup of old rate-limit entries
setInterval(() => {
  const now = Date.now();
  for (const [email, entry] of propertyRateLimits) {
    const newest = Math.max(entry.buy || 0, entry.upgrade || 0, entry.tax || 0);
    if (now - newest > 60 * 1000) propertyRateLimits.delete(email);
  }
}, 60 * 1000);

const MAX_CONCURRENCY = 15;

function pruneTicks(ticks, lastProcessedWeek, now, trailingAlreadyAdded = false) {
  if (!Array.isArray(ticks) || ticks.length === 0) return ticks;
  if (!trailingAlreadyAdded) {
    const safetyCutoff = now - (26 * 7 * 24 * 60 * 60 * 1000);
    return ticks.filter(t => t && typeof t.endTime === 'number' && t.endTime >= safetyCutoff);
  }
  let cutoff = now - (8 * 7 * 24 * 60 * 60 * 1000);
  if (lastProcessedWeek) {
    const lastStart = DateTime.fromISO(lastProcessedWeek, { zone: 'Europe/London' }).toMillis();
    cutoff = Math.min(cutoff, lastStart - (2 * 7 * 24 * 60 * 60 * 1000));
  }
  return ticks.filter(t => t && typeof t.endTime === 'number' && t.endTime >= cutoff);
}

function buildPropertyIncomeHistory(details, player) {
  if (!details || details.length === 0) return [];

  const advanced = hasAdvancedBookkeeping(player);
  const basic = hasBookkeeping(player);
  if (!basic && !advanced) return [];

  if (advanced) {
    if (details.length > ADVANCED_PROPERTY_HISTORY_CAP) {
      const total = details.reduce((s, d) => s + d.award, 0);
      return [{ amount: total, description: 'Property Income' }];
    }
    return details.map(d => ({
      amount: d.award,
      description: `Property Income (${d.name})`
    }));
  }

  const sorted = [...details].sort((a, b) => a.dueTime - b.dueTime);
  const groups = [];
  let currentGroup = [sorted[0]];

  for (let i = 1; i < sorted.length; i++) {
    const groupStart = currentGroup[0];
    const curr = sorted[i];
    if (curr.dueTime - groupStart.dueTime <= PROPERTY_INCOME_BATCH_WINDOW_MS) {
      currentGroup.push(curr);
    } else {
      groups.push(currentGroup);
      currentGroup = [curr];
    }
  }
  groups.push(currentGroup);

  return groups.map(group => ({
    amount: group.reduce((s, d) => s + d.award, 0),
    description: 'Property Income'
  }));
}

// A dead character keeps its properties until the player starts a new life, but
// they no longer pay out, and nothing can be bought, upgraded or paid for them.
function isDead(player) {
  return player.dead === true || (player.health ?? 100) <= 0;
}

function getSocketEmail(socket) {
  return (socket && socket.data && socket.data.email) || socket.email || null;
}

function getOnlineSocket(onlineSockets, displayName, email) {
  if (!onlineSockets) return null;
  if (displayName && onlineSockets.get(displayName)) return onlineSockets.get(displayName);
  if (email && onlineSockets.get(email)) return onlineSockets.get(email);
  return null;
}

function initPropertyService(schedulerDeps) {
  if (!schedulerDeps) return;
  // Merge. Replacing the object dropped `db` that rebuild had just stored,
  // so the timer fired and then returned without paying rent.
  deps = { ...(deps || {}), ...schedulerDeps };
}

function scheduleNext() {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  if (pending.size === 0) return;

  let earliest = Infinity;
  for (const t of pending.values()) {
    if (t < earliest) earliest = t;
  }
  if (earliest === Infinity) return;

  const delay = Math.max(0, earliest - Date.now());
  timer = setTimeout(async () => {
    await processDueProperties();
    scheduleNext();
  }, Math.min(delay + 50, 2147483647));
}

function registerPlayer(email, nextClaimTime) {
  if (!email) return;
  if (typeof nextClaimTime === 'number' && nextClaimTime > 0) {
    pending.set(email, nextClaimTime);
  } else {
    pending.delete(email);
  }
  scheduleNext();
}

function unregisterPlayer(email) {
  pending.delete(email);
}

// Wakes up for the player's next payment, or for the tax deadline if that comes
// first, so an unpaid bill freezes their properties exactly on time.
function schedulePlayer(email, player, nextClaimTime) {
  if (!nextClaimTime || activeFreezeAt(player)) {
    unregisterPlayer(email);
    return;
  }
  const deadline = unpaidBillDeadline(player);
  registerPlayer(email, deadline ? Math.min(nextClaimTime, deadline) : nextClaimTime);
}

// Pays what is due up to `capTime` and brings the tax up to date. Changes `player`.
function settleIncome(player, capTime, now) {
  const awardResult = calculateClaimAward(player, capTime);
  player.propertyClaims = awardResult.updatedClaims;

  if (awardResult.ticks && awardResult.ticks.length > 0) {
    const existing = Array.isArray(player.propertyIncomeTicks) ? player.propertyIncomeTicks : [];
    player.propertyIncomeTicks = pruneTicks(
      [...existing, ...awardResult.ticks],
      player.propertyTaxLastProcessedWeek,
      now,
      !!player.propertyTaxTrailingAlreadyAdded
    );
  }

  const taxUpdates = applyTaxRebuild(player, now);
  Object.assign(player, taxUpdates);
  return { player, awardResult, taxUpdates };
}

async function processDueProperties(now = Date.now()) {
  const due = [];
  for (const [email, nextTime] of pending) {
    if (nextTime <= now) due.push(email);
  }
  if (due.length === 0) return;

  for (let i = 0; i < due.length; i += MAX_CONCURRENCY) {
    const batch = due.slice(i, i + MAX_CONCURRENCY);
    await Promise.allSettled(batch.map(email => processPlayerPropertyIncome(email, now)));
  }
}

async function processPlayerPropertyIncome(email, now = Date.now()) {
  if (!deps || !deps.db) {
    console.error('[Properties] Passive income skipped — scheduler has no database connection');
    if (pending.has(email)) pending.set(email, Date.now() + 15000);
    return;
  }
  if (processing.has(email)) return;
  processing.add(email);

  const { db, onlineSockets } = deps;
  const playerRef = db.collection('players').doc(email);

  try {
    const result = await db.runTransaction(async (tx) => {
      const snap = await tx.get(playerRef);
      if (!snap.exists) {
        pending.delete(email);
        return null;
      }

      let player = snap.data();
      if (isDead(player)) {
        pending.delete(email);
        return null;
      }
      const owned = Array.isArray(player.ownedProperties) ? player.ownedProperties : [];

      if (owned.length === 0) {
        if (player.hasActiveProperties === true || player.nextPropertyClaimTime != null) {
          tx.update(playerRef, {
            hasActiveProperties: false,
            nextPropertyClaimTime: null
          });
        }
        return { nextClaimTime: null, displayName: player.displayName, email };
      }

      const capTime = incomeCapTime(player, now);
      let settled = settleIncome(player, capTime, now);
      // After downtime, the bill and its deadline can both lie in the past. Then
      // start over and pay only up to the freeze.
      const frozeAt = settled.taxUpdates.propertyTaxFreezeAt;
      if (frozeAt && frozeAt < capTime) settled = settleIncome(snap.data(), frozeAt, now);

      player = settled.player;
      const { awardResult, taxUpdates } = settled;
      const totalAward = awardResult.totalAward || 0;

      const nextClaimTime = getEarliestNextClaimTime(player.propertyClaims, owned);
      const newBalance = Math.round((player.balance || 0) + totalAward);
      player.balance = newBalance;

      const updates = {
        balance: admin.firestore.FieldValue.increment(totalAward),
        propertyClaims: player.propertyClaims,
        nextPropertyClaimTime: nextClaimTime,
        hasActiveProperties: owned.length > 0,
        propertyIncomeTicks: player.propertyIncomeTicks || [],
        ...taxUpdates
      };
      delete updates.shouldHideSection;

      tx.update(playerRef, updates);

      const historyEntries = totalAward > 0
        ? buildPropertyIncomeHistory(awardResult.details || [], player)
        : [];

      let runningBalance = Math.round((player.balance || 0) - totalAward);
      for (const entry of historyEntries) {
        runningBalance += entry.amount;
        const incomeRef = playerRef.collection('transactions').doc();
        tx.set(incomeRef, {
          amount: entry.amount,
          description: entry.description,
          balanceAfter: runningBalance,
          timestamp: admin.firestore.FieldValue.serverTimestamp(),
          type: 'income'
        });
      }

            const nextPropertyPayouts = getNextPayouts(player, now);
      const availableBalance = getAvailableBalance(player);
      const nextPropertyTaxBillAt = getNextPropertyTaxBillAt(now);
      const currentPeriodPropertyIncome = hasBookkeeping(player)
  ? getCurrentPeriodPropertyIncome(player, now)
  : null;

      return {
        totalAward,
        newBalance,
        nextClaimTime,
        displayName: player.displayName,
        email,
        propertyClaims: player.propertyClaims,
        nextPropertyPayouts,
        availableBalance,
        nextPropertyTaxBillAt,
        ...(currentPeriodPropertyIncome != null && { currentPeriodPropertyIncome }),
        taxUpdates,
        historyEntries,
        updatedPlayer: {
          ...player,
          balance: newBalance,
          nextPropertyClaimTime: nextClaimTime,
          nextPropertyPayouts,
          availableBalance,
          nextPropertyTaxBillAt,
          ...(currentPeriodPropertyIncome != null && { currentPeriodPropertyIncome }),
        }
      };
    });

    processing.delete(email);
    if (!result) return;

    schedulePlayer(email, result.updatedPlayer, result.nextClaimTime);

    const socket = getOnlineSocket(onlineSockets, result.displayName, email);
    if (socket) {
      socket.emit('update-stats', prepareForClient(result.updatedPlayer));
      if (result.totalAward > 0) {
        socket.emit('income-claimed', { amount: result.totalAward });
      }
      for (const entry of result.historyEntries || []) {
        const txPayload = {
          amount: entry.amount,
          description: entry.description,
          balanceAfter: result.newBalance
        };
        if (hasAdvancedBookkeeping(result.updatedPlayer)) {
          txPayload.timestamp = Date.now();
        }
        socket.emit('new-transaction', txPayload);
      }
    }
  } catch (err) {
    processing.delete(email);
    console.error('[Properties] processPlayerPropertyIncome error:', err.message || err);
    // A past due time would make scheduleNext() retry immediately forever.
    if (pending.has(email)) pending.set(email, Date.now() + 15000);
  }
}

async function buyProperty(db, socket, propertyName) {
  const email = getSocketEmail(socket);
  if (!email || typeof propertyName !== 'string') return;
  if (isRateLimited(email, 'buy', 3000)) return;

  const prop = getProperty(propertyName);
  if (!prop) return;

  const playerRef = db.collection('players').doc(email);

  try {
    const result = await db.runTransaction(async (tx) => {
      const snap = await tx.get(playerRef);
      if (!snap.exists) return null;

      const player = snap.data();
      if (isDead(player)) return { skip: true };
      const wasCleaned = cleanupExpiredCrimeFreeze(player);

      const validation = validateBuyProperty(player, propertyName);
      if (validation === 'already_owned' || validation === 'invalid_property') {
        return { skip: true };
      }

      const available = getAvailableBalance(player);
      if (available < prop.cost) {
        throw new Error('Not enough money (some funds may be temporarily frozen)');
      }

      const now = Date.now();
      const bornFrozen = bornFrozenLastClaim(player, now);
      const lastClaim = bornFrozen != null ? bornFrozen : now;

      const stamp = getRateStamp(propertyName, [], player, lastClaim);
      const newOwned = [...(player.ownedProperties || []), propertyName];
      const newClaims = [...(player.propertyClaims || []), {
        name: propertyName,
        lastClaim,
        rate: stamp.rate,
        rateRaw: stamp.rateRaw,
        rateHistory: [{ at: lastClaim, rateRaw: stamp.rateRaw }]
      }];

      player.ownedProperties = newOwned;
      player.propertyClaims = newClaims;

      const taxUpdates = applyTaxRebuild(player, now);
      Object.assign(player, taxUpdates);

      const nextClaimTime = getEarliestNextClaimTime(player.propertyClaims, newOwned);
      const newBalance = (player.balance || 0) - prop.cost;
      player.balance = newBalance;

      const nextPropertyPayouts = getNextPayouts(player, now);
      const availableBalance = getAvailableBalance(player);
      const nextPropertyTaxBillAt = getNextPropertyTaxBillAt(now);
      const currentPeriodPropertyIncome = hasBookkeeping(player)
  ? getCurrentPeriodPropertyIncome(player, now)
  : null;

      const updates = {
        balance: admin.firestore.FieldValue.increment(-prop.cost),
        ownedProperties: newOwned,
        propertyClaims: player.propertyClaims,
        hasActiveProperties: true,
        nextPropertyClaimTime: nextClaimTime,
        ...taxUpdates
      };
      delete updates.shouldHideSection;

      if (wasCleaned) {
        updates.crimeFreezeUntil = admin.firestore.FieldValue.delete();
        updates.frozenCrimeMoney = admin.firestore.FieldValue.delete();
      }

      tx.update(playerRef, updates);

      const txRef = playerRef.collection('transactions').doc();
      tx.set(txRef, {
        amount: -prop.cost,
        description: `Property Purchased: ${propertyName}`,
        balanceAfter: newBalance,
        timestamp: admin.firestore.FieldValue.serverTimestamp(),
        type: 'purchase'
      });

      return {
        cost: prop.cost,
        newBalance,
        nextClaimTime,
        propertyTaxFreezeAt: taxUpdates.propertyTaxFreezeAt || null,
        nextPropertyPayouts,
        availableBalance,
        nextPropertyTaxBillAt,
        ...(currentPeriodPropertyIncome != null && { currentPeriodPropertyIncome }),
        updatedPlayer: {
          ...player,
          balance: newBalance,
          ownedProperties: newOwned,
          propertyClaims: player.propertyClaims,
          hasActiveProperties: true,
          nextPropertyClaimTime: nextClaimTime,
          nextPropertyPayouts,
          availableBalance,
          nextPropertyTaxBillAt,
          ...(currentPeriodPropertyIncome != null && { currentPeriodPropertyIncome }),
          ...taxUpdates
        }
      };
    });

    if (!result || result.skip) return;

    schedulePlayer(email, result.updatedPlayer, result.nextClaimTime);

    const txPayload = {
      amount: -result.cost,
      description: `Property Purchased: ${propertyName}`,
      balanceAfter: result.newBalance
    };
    if (hasAdvancedBookkeeping(result.updatedPlayer)) {
      txPayload.timestamp = Date.now();
    }
    socket.emit('new-transaction', txPayload);
    socket.emit('update-stats', prepareForClient(result.updatedPlayer));
  } catch (err) {
    if (err.message && err.message.includes('Not enough money')) {
      socket.emit('error', {
        message: 'Not enough money (some funds may be temporarily frozen)'
      });
    } else {
      console.error('[Properties] buyProperty error:', err.message || err);
    }
  }
}

async function buyUpgrade(db, socket, propertyName, upgradeName) {
  const email = getSocketEmail(socket);
  if (!email || typeof propertyName !== 'string' || typeof upgradeName !== 'string') return;
  if (isRateLimited(email, 'upgrade', 3000)) return;

  const cost = getUpgradeCost(propertyName, upgradeName);
  if (cost === undefined) return;

  const playerRef = db.collection('players').doc(email);

  try {
    const result = await db.runTransaction(async (tx) => {
      const snap = await tx.get(playerRef);
      if (!snap.exists) return null;

      let player = snap.data();
      if (isDead(player)) return { skip: true };
      const wasCleaned = cleanupExpiredCrimeFreeze(player);

      const validation = validateBuyUpgrade(player, propertyName, upgradeName);
      if (validation) return { skip: true };

      const available = getAvailableBalance(player);
      if (available < cost) {
        throw new Error('Not enough money (some funds may be temporarily frozen)');
      }

      const now = Date.now();
      const capTime = incomeCapTime(player, now);

      const settled = settleOverdueForProperty(player, propertyName, capTime);
      const overdueAward = settled.award || 0;
      player.propertyClaims = settled.claims;

      if (settled.ticks && settled.ticks.length > 0) {
        const existing = Array.isArray(player.propertyIncomeTicks) ? player.propertyIncomeTicks : [];
        player.propertyIncomeTicks = pruneTicks(
          [...existing, ...settled.ticks],
          player.propertyTaxLastProcessedWeek,
          now,
          !!player.propertyTaxTrailingAlreadyAdded
        );
      }

      const ownedUpgrades = { ...(player.ownedUpgrades || {}) };
      const list = Array.isArray(ownedUpgrades[propertyName]) ? ownedUpgrades[propertyName] : [];
      ownedUpgrades[propertyName] = [...list, upgradeName];
      player.ownedUpgrades = ownedUpgrades;

      const restamped = withEstateRates(player, now);
      player.propertyClaims = restamped.claims;

      const newStamp = getRateStamp(propertyName, ownedUpgrades[propertyName], player, now);
      const claim = player.propertyClaims.find(c => c.name === propertyName);
      if (claim) {
        if (!Array.isArray(claim.rateHistory)) {
          claim.rateHistory = [{ at: claim.lastClaim || now, rateRaw: claim.rateRaw || newStamp.rateRaw }];
        }
        const last = claim.rateHistory[claim.rateHistory.length - 1];
        if (!last || last.rateRaw !== newStamp.rateRaw) {
          claim.rateHistory.push({ at: now, rateRaw: newStamp.rateRaw });
        }
        claim.rateRaw = newStamp.rateRaw;
        claim.rate = newStamp.rate;
      }

      const taxUpdates = applyTaxRebuild(player, now);
      Object.assign(player, taxUpdates);

      const nextClaimTime = getEarliestNextClaimTime(
        player.propertyClaims,
        player.ownedProperties || []
      );

      const startBalance = Math.round(player.balance || 0);
      const newBalance = startBalance + overdueAward - cost;
      player.balance = newBalance;

      const nextPropertyPayouts = getNextPayouts(player, now);
      const availableBalance = getAvailableBalance(player);
      const nextPropertyTaxBillAt = getNextPropertyTaxBillAt(now);
      const currentPeriodPropertyIncome = hasBookkeeping(player)
  ? getCurrentPeriodPropertyIncome(player, now)
  : null;

      const updates = {
        balance: admin.firestore.FieldValue.increment(overdueAward - cost),
        ownedUpgrades,
        propertyClaims: player.propertyClaims,
        nextPropertyClaimTime: nextClaimTime,
        propertyIncomeTicks: player.propertyIncomeTicks || [],
        ...taxUpdates
      };
      delete updates.shouldHideSection;

      if (wasCleaned) {
        updates.crimeFreezeUntil = admin.firestore.FieldValue.delete();
        updates.frozenCrimeMoney = admin.firestore.FieldValue.delete();
      }

      tx.update(playerRef, updates);

      const historyEntries = overdueAward > 0
        ? buildPropertyIncomeHistory(settled.details || [], player)
        : [];

      let runningBalance = startBalance;
      for (const entry of historyEntries) {
        runningBalance += entry.amount;
        const incomeRef = playerRef.collection('transactions').doc();
        tx.set(incomeRef, {
          amount: entry.amount,
          description: entry.description,
          balanceAfter: runningBalance,
          timestamp: admin.firestore.FieldValue.serverTimestamp(),
          type: 'income'
        });
      }

      const purchaseRef = playerRef.collection('transactions').doc();
      tx.set(purchaseRef, {
        amount: -cost,
        description: `Upgrade Purchased: ${upgradeName} on ${propertyName}`,
        balanceAfter: newBalance,
        timestamp: admin.firestore.FieldValue.serverTimestamp(),
        type: 'purchase'
      });

      return {
        cost,
        overdueAward,
        historyEntries,
        nextClaimTime,
        newBalance,
        propertyTaxFreezeAt: taxUpdates.propertyTaxFreezeAt || null,
                nextPropertyPayouts,
        availableBalance,
        nextPropertyTaxBillAt,
        ...(currentPeriodPropertyIncome != null && { currentPeriodPropertyIncome }),
        updatedPlayer: {
          ...player,
          balance: newBalance,
          ownedUpgrades,
          propertyClaims: player.propertyClaims,
          nextPropertyClaimTime: nextClaimTime,
          nextPropertyPayouts,
          availableBalance,
          nextPropertyTaxBillAt,
          ...(currentPeriodPropertyIncome != null && { currentPeriodPropertyIncome }),
          ...taxUpdates
        }
      };
    });

    if (!result || result.skip) return;

    schedulePlayer(email, result.updatedPlayer, result.nextClaimTime);

    for (const entry of result.historyEntries || []) {
      const txPayload = {
        amount: entry.amount,
        description: entry.description,
        balanceAfter: result.newBalance
      };
      if (hasAdvancedBookkeeping(result.updatedPlayer)) {
        txPayload.timestamp = Date.now();
      }
      socket.emit('new-transaction', txPayload);
    }
    const purchasePayload = {
      amount: -result.cost,
      description: `Upgrade Purchased: ${upgradeName} on ${propertyName}`,
      balanceAfter: result.newBalance
    };
    if (hasAdvancedBookkeeping(result.updatedPlayer)) {
      purchasePayload.timestamp = Date.now();
    }
    socket.emit('new-transaction', purchasePayload);
    socket.emit('update-stats', prepareForClient(result.updatedPlayer));
  } catch (err) {
    if (err.message && err.message.includes('Not enough money')) {
      socket.emit('error', {
        message: 'Not enough money (some funds may be temporarily frozen)'
      });
    } else {
      console.error('[Properties] buyUpgrade error:', err.message || err);
    }
  }
}

async function claimIncome(db, socket) {
  const email = getSocketEmail(socket);
  if (!email) return;
  await processPlayerPropertyIncome(email, Date.now());
}

async function payPropertyTax(db, socket) {
  const email = getSocketEmail(socket);
  if (!email) return;
  if (isRateLimited(email, 'tax', 5000)) return;

  const playerRef = db.collection('players').doc(email);

  let result;
  try {
    result = await db.runTransaction(async (tx) => {
      const snap = await tx.get(playerRef);
      if (!snap.exists) return { error: 'player_not_found' };

      let player = snap.data();
      if (isDead(player)) return { error: 'dead' };
      const available = getAvailableBalance(player);
      const payment = buildPaymentUpdates(player, available);

      if (payment.error) {
        return { error: payment.error };
      }

      const now = Date.now();
      const freezeAt = activeFreezeAt(player, now);

      // Pause-resume: for any cycle that was still open when the freeze started,
      // advance lastClaim by the frozen duration so remaining time is preserved
      // and no income is awarded for the period the property was frozen.
      if (freezeAt && now >= freezeAt) {
        const intervalMs = CLAIM_INTERVAL_MS;
        player.propertyClaims = (player.propertyClaims || []).map(claim => {
          if (!claim || typeof claim.lastClaim !== 'number') return claim;

          const last = claim.lastClaim;
          // Open cycle at freeze time (frozenLastClaim left lastClaim unchanged)
          if (last + intervalMs > freezeAt) {
            const elapsedBeforeFreeze = Math.max(0, freezeAt - last);
            return {
              ...claim,
              lastClaim: now - elapsedBeforeFreeze
            };
          }
          // Cycles that had already completed intervals before freeze
          // were already advanced by frozenLastClaim; leave them alone.
          return claim;
        });
      }

      player.propertyTaxUnpaidBill = 0;
      player.propertyTaxFreezeAt = null;
      player.propertyTaxTrailingAlreadyAdded = payment.propertyTaxTrailingAlreadyAdded;
      player.propertyTaxGraceIncomeSnapshot = payment.propertyTaxGraceIncomeSnapshot;

      const taxUpdates = applyTaxRebuild(player, now);
      Object.assign(player, taxUpdates);

      const owned = Array.isArray(player.ownedProperties) ? player.ownedProperties : [];
      const nextClaimTime = getEarliestNextClaimTime(player.propertyClaims, owned);
      const nextPropertyPayouts = getNextPayouts(player, now);
      const nextPropertyTaxBillAt = getNextPropertyTaxBillAt(now);
      const currentPeriodPropertyIncome = hasBookkeeping(player)
  ? getCurrentPeriodPropertyIncome(player, now)
  : null;

      const bill = Math.abs(payment.balanceDelta);
      const newBalance = Math.round((player.balance || 0) - bill);
      player.balance = newBalance;
      const availableBalance = getAvailableBalance(player);

      const updates = {
        balance: admin.firestore.FieldValue.increment(payment.balanceDelta),
        propertyTaxUnpaidBill: 0,
        propertyTaxFreezeAt: null,
        propertyTaxTrailingAlreadyAdded: payment.propertyTaxTrailingAlreadyAdded,
        propertyTaxGraceIncomeSnapshot: payment.propertyTaxGraceIncomeSnapshot,
        propertyClaims: player.propertyClaims,
        nextPropertyClaimTime: nextClaimTime,
        ...taxUpdates
      };
      delete updates.shouldHideSection;

      tx.update(playerRef, updates);

      const historyRef = playerRef.collection('transactions').doc();
      tx.set(historyRef, {
        amount: -bill,
        description: 'Property Tax Paid',
        balanceAfter: newBalance,
        timestamp: admin.firestore.FieldValue.serverTimestamp(),
        type: 'expense'
      });

      return {
        success: true,
        bill,
        newBalance,
        displayName: player.displayName,
        propertyClaims: player.propertyClaims,
        ownedProperties: owned,
        nextClaimTime,
                nextPropertyPayouts,
        availableBalance,
        nextPropertyTaxBillAt,
        ...(currentPeriodPropertyIncome != null && { currentPeriodPropertyIncome }),
        updatedPlayer: {
          ...player,
          balance: newBalance,
          propertyTaxUnpaidBill: 0,
          propertyTaxFreezeAt: null,
          nextPropertyClaimTime: nextClaimTime,
          nextPropertyPayouts,
          availableBalance,
          nextPropertyTaxBillAt,
          ...(currentPeriodPropertyIncome != null && { currentPeriodPropertyIncome }),
        }
      };
    });
  } catch (err) {
    console.error('[Properties] payPropertyTax error:', err.message || err);
    socket.emit('error', { message: 'Could not pay property tax. Try again.' });
    return;
  }

  if (!result || result.error) {
    const messages = {
      no_bill: 'You have no unpaid property tax.',
      insufficient_funds: 'Not enough available money to pay the tax.',
      player_not_found: 'Player not found.',
      dead: 'You are dead.'
    };
    socket.emit('error', { message: messages[result?.error] || 'Payment failed.' });
    return;
  }

  socket.emit('update-stats', prepareForClient(result.updatedPlayer));
  const taxPayload = {
    amount: -result.bill,
    description: 'Property Tax Paid',
    balanceAfter: result.newBalance
  };
  if (hasAdvancedBookkeeping(result.updatedPlayer)) {
    taxPayload.timestamp = Date.now();
  }
  socket.emit('new-transaction', taxPayload);

  schedulePlayer(email, result.updatedPlayer, result.nextClaimTime);
}

async function rebuildPropertyScheduler(db) {
  if (!deps) deps = { db, onlineSockets: null };
  else deps.db = db;

  const snap = await db.collection('players')
    .where('hasActiveProperties', '==', true)
    .get();

  for (const doc of snap.docs) {
    const data = doc.data();
    const owned = Array.isArray(data.ownedProperties) ? data.ownedProperties : [];
    if (owned.length === 0 || isDead(data)) continue;

    const claims = Array.isArray(data.propertyClaims) ? data.propertyClaims : [];
    const earliest = getEarliestNextClaimTime(claims, owned);
    // A deadline that passed while the server was down still needs one run.
    if (earliest && !data.propertyTaxFreezeAt) {
      registerPlayer(doc.id, Math.min(earliest, unpaidBillDeadline(data) ?? earliest));
    }
  }
}

function startPropertyScheduler(db, schedulerDeps) {
  // `db` must win. server.js calls this as startPropertyScheduler(db, { onlineSockets }).
  initPropertyService({
    ...(schedulerDeps || {}),
    db,
  });
  scheduleNext();
  console.log(`[Properties] Passive income scheduler started (${pending.size} player(s))`);
}

function stopPropertyScheduler() {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  pending.clear();
}

async function processOverduePropertiesForPlayer(db, email) {
  await processPlayerPropertyIncome(email, Date.now());
}

async function restampPlayerEstateRates(db, email, onlineSockets) {
  if (!email) return;
  const playerRef = db.collection('players').doc(email);

  try {
    const result = await db.runTransaction(async (tx) => {
      const snap = await tx.get(playerRef);
      if (!snap.exists) return null;

      let player = snap.data();
      if (isDead(player)) return null;
      const now = Date.now();

      const restamped = withEstateRates(player, now);
      player.propertyClaims = restamped.claims;

      const taxUpdates = applyTaxRebuild(player, now);
      Object.assign(player, taxUpdates);

      const owned = Array.isArray(player.ownedProperties) ? player.ownedProperties : [];
      const nextClaimTime = getEarliestNextClaimTime(player.propertyClaims, owned);
      const nextPropertyPayouts = getNextPayouts(player, now);
      const availableBalance = getAvailableBalance(player);
      const nextPropertyTaxBillAt = getNextPropertyTaxBillAt(now);
      const currentPeriodPropertyIncome = hasBookkeeping(player)
  ? getCurrentPeriodPropertyIncome(player, now)
  : null;

      const updates = {
        propertyClaims: player.propertyClaims,
        nextPropertyClaimTime: nextClaimTime,
        ...taxUpdates
      };
      delete updates.shouldHideSection;

      tx.update(playerRef, updates);

      return {
        displayName: player.displayName,
        email,
        nextClaimTime,
        propertyTaxFreezeAt: taxUpdates.propertyTaxFreezeAt || null,
        updatedPlayer: {
          ...player,
          nextPropertyClaimTime: nextClaimTime,
          nextPropertyPayouts,
          availableBalance,
          nextPropertyTaxBillAt,
          ...(currentPeriodPropertyIncome != null && { currentPeriodPropertyIncome }),
        }
      };
    });

    if (!result) return;

    schedulePlayer(email, result.updatedPlayer, result.nextClaimTime);

    const socket = getOnlineSocket(onlineSockets, result.displayName, email);
    if (socket) {
      socket.emit('update-stats', prepareForClient(result.updatedPlayer));
      // Lightweight event for instant Properties screen update
      socket.emit('property-payouts-updated', {
        nextPropertyPayouts: result.updatedPlayer.nextPropertyPayouts
      });
    }
  } catch (err) {
    console.error('[Properties] restampPlayerEstateRates error:', err.message || err);
  }
}

module.exports = {
  propertyService: {
    buyProperty,
    buyUpgrade,
    claimIncome,
    payPropertyTax
  },
  rebuildPropertyScheduler,
  startPropertyScheduler,
  stopPropertyScheduler,
  processOverduePropertiesForPlayer,
  restampPlayerEstateRates,
  initPropertyService,
  pruneTicks
};
