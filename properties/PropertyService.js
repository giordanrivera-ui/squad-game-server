/**
 * PropertyService – database mutations + passive income scheduler
 * with Property Tax integration.
 *
 * Fixes applied:
 * - Income awarding is capped at freeze time (incomeCapTime).
 * - Ticks are stored and pruned on every award.
 * - Scheduler will not register or advance past an active freeze.
 * - Tax rebuild runs on login, buy, upgrade, and claim paths.
 * - Born-frozen purchases set lastClaim to the freeze timestamp.
 * - payPropertyTax clears freeze fields only (does not rewrite lastClaim).
 */

const admin = require('firebase-admin');
const { DateTime } = require('luxon');
const {
  getAvailableBalance,
  cleanupExpiredCrimeFreeze,
  hasBookkeeping,
  hasAdvancedBookkeeping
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
  validateBuyUpgrade
} = require('./PropertyCalculator');
const {
  applyTaxRebuild,
  incomeCapTime,
  buildPaymentUpdates,
  bornFrozenLastClaim
} = require('./propertyTaxIntegration');

function withEstateRates(player, now = Date.now()) {
  const claims = Array.isArray(player.propertyClaims) ? player.propertyClaims : [];
  const owned = Array.isArray(player.ownedProperties) ? player.ownedProperties : [];
  const ownedUpgrades = player.ownedUpgrades || {};
  let changed = false;

  const next = claims.map(claim => {
    if (!owned.includes(claim.name)) return claim;

    const lastClaim = claim.lastClaim || 0;
    // Only restamp the current open interval (same rule as before)
    if (now - lastClaim >= CLAIM_INTERVAL_MS) return claim;

    const stamp = getRateStamp(claim.name, ownedUpgrades[claim.name] || [], player, now);

    // Build or update rateHistory if rateRaw changed
    let rateHistory = Array.isArray(claim.rateHistory) ? [...claim.rateHistory] : [];
    if (rateHistory.length === 0) {
      // First time we see this claim – seed it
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
  deps = schedulerDeps || deps;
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
  if (!deps || !deps.db) return;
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
      const owned = Array.isArray(player.ownedProperties) ? player.ownedProperties : [];

      if (owned.length === 0) {
        if (player.hasActiveProperties === true || player.nextPropertyClaimTime != null) {
          tx.update(playerRef, {
            hasActiveProperties: false,
            nextPropertyClaimTime: null
          });
        }
        return { nextClaimTime: null, displayName: player.displayName, award: 0, historyEntries: [] };
      }

      // Cap award at freeze time if freeze is active
      const capTime = incomeCapTime(player, now);
      const awarded = calculateClaimAward(player, capTime);

      // Store and prune ticks
      if (awarded.ticks && awarded.ticks.length > 0) {
        const existing = Array.isArray(player.propertyIncomeTicks) ? player.propertyIncomeTicks : [];
        player.propertyIncomeTicks = pruneTicks(
          [...existing, ...awarded.ticks],
          player.propertyTaxLastProcessedWeek,
          now,
          !!player.propertyTaxTrailingAlreadyAdded
        );
      }

      player.propertyClaims = awarded.updatedClaims;
const restamped = withEstateRates(player, now);
const claimsToSave = restamped.claims;

// Rebuild tax state after award (may replace claims with frozen versions)
const taxUpdates = applyTaxRebuild(player, now);
Object.assign(player, taxUpdates);

// Use frozen claims if the rebuild produced them; otherwise use the restamped ones
const finalClaims = taxUpdates.propertyClaims || claimsToSave;

const totalAward = awarded.totalAward;
const details = awarded.details;
const nextClaimTime = getEarliestNextClaimTime(finalClaims, owned);

const updates = {
  propertyClaims: finalClaims,
  hasActiveProperties: true,
  nextPropertyClaimTime: nextClaimTime,
  propertyIncomeTicks: player.propertyIncomeTicks || [],
  ...taxUpdates
};
delete updates.shouldHideSection;

      if (totalAward > 0) {
        updates.balance = admin.firestore.FieldValue.increment(totalAward);
      }

      tx.update(playerRef, updates);

      const historyEntries = totalAward > 0
        ? buildPropertyIncomeHistory(details || [], player)
        : [];

      if (historyEntries.length > 0) {
        let runningBalance = Math.round(player.balance || 0);
        for (const entry of historyEntries) {
          runningBalance += entry.amount;
          const txRef = playerRef.collection('transactions').doc();
          tx.set(txRef, {
            amount: entry.amount,
            description: entry.description,
            balanceAfter: runningBalance,
            timestamp: admin.firestore.FieldValue.serverTimestamp(),
            type: 'income'
          });
        }
      }

      return {
        award: totalAward,
        nextClaimTime,
        displayName: player.displayName,
        email,
        newBalance: Math.round((player.balance || 0) + totalAward),
        historyEntries,
        propertyClaims: finalClaims,
        hasActiveProperties: true,
        propertyTaxFreezeAt: taxUpdates.propertyTaxFreezeAt || null,
        propertyTaxUnpaidBill: taxUpdates.propertyTaxUnpaidBill || 0
      };
    });

    if (!result) return;

    // Do not schedule past an active freeze
    const freezeAt = result.propertyTaxFreezeAt;
    if (result.nextClaimTime && !(freezeAt && Date.now() >= freezeAt)) {
      registerPlayer(email, result.nextClaimTime);
    } else {
      unregisterPlayer(email);
    }

    if (onlineSockets && (result.award > 0 || result.propertyClaims)) {
      const socket = getOnlineSocket(onlineSockets, result.displayName, email);
      if (socket) {
        socket.emit('update-stats', {
          balance: result.newBalance,
          propertyClaims: result.propertyClaims,
          propertyTaxUnpaidBill: result.propertyTaxUnpaidBill,
          propertyTaxFreezeAt: result.propertyTaxFreezeAt
        });
        if (result.award > 0) {
          socket.emit('income-claimed', { amount: result.award });
        }
      }
    }
  } catch (err) {
    console.error(`[Properties] processPlayerPropertyIncome error (${email}):`, err.message || err);
  } finally {
    processing.delete(email);
  }
}

async function processOverduePropertiesForPlayer(db, email, onlineSockets) {
  if (!email) return;

  if (!deps) {
    deps = { db, onlineSockets };
  } else {
    deps.db = db;
    if (onlineSockets) deps.onlineSockets = onlineSockets;
  }

  try {
    const playerRef = db.collection('players').doc(email);
    const doc = await playerRef.get();
    if (!doc.exists) return;

    let player = doc.data();
    const owned = Array.isArray(player.ownedProperties) ? player.ownedProperties : [];

    const taxUpdates = applyTaxRebuild(player, Date.now());
    const taxChanged =
      (player.propertyTaxUnpaidBill || 0) !== (taxUpdates.propertyTaxUnpaidBill || 0) ||
      (player.propertyTaxFreezeAt || null) !== (taxUpdates.propertyTaxFreezeAt || null) ||
      (player.propertyTaxLastProcessedWeek || null) !== (taxUpdates.propertyTaxLastProcessedWeek || null) ||
      !!player.propertyTaxTrailingAlreadyAdded !== !!taxUpdates.propertyTaxTrailingAlreadyAdded ||
      !!taxUpdates.propertyClaims;

    if (taxChanged) {
      const updates = { ...taxUpdates };
      delete updates.shouldHideSection;
      await playerRef.update(updates);
      Object.assign(player, taxUpdates);
    }

    if (owned.length === 0) {
      pending.delete(email);
      return;
    }

    const claims = Array.isArray(player.propertyClaims) ? player.propertyClaims : [];
    const earliest = getEarliestNextClaimTime(claims, owned);
    const now = Date.now();
    const cap = incomeCapTime(player, now);

    if (earliest && earliest <= cap) {
      await processPlayerPropertyIncome(email, now);
    } else if (earliest && !(player.propertyTaxFreezeAt && now >= player.propertyTaxFreezeAt)) {
      registerPlayer(email, earliest);
    } else {
      unregisterPlayer(email);
    }
  } catch (err) {
    console.error(`[Properties] processOverduePropertiesForPlayer error (${email}):`, err.message || err);
  }
}

async function restampPlayerEstateRates(db, email, onlineSockets) {
  if (!email || !db) return;
  const playerRef = db.collection('players').doc(email);

  try {
    const result = await db.runTransaction(async (tx) => {
      const snap = await tx.get(playerRef);
      if (!snap.exists) return null;
      const player = snap.data();
      const restamped = withEstateRates(player, Date.now());
      if (!restamped.changed) return null;
      tx.update(playerRef, { propertyClaims: restamped.claims });
      return { displayName: player.displayName, propertyClaims: restamped.claims };
    });

    if (!result || !onlineSockets) return;
    const socket = getOnlineSocket(onlineSockets, result.displayName, email);
    if (socket) socket.emit('update-stats', { propertyClaims: result.propertyClaims });
  } catch (err) {
    console.error(`[Properties] restampPlayerEstateRates error (${email}):`, err.message || err);
  }
}

async function buyProperty(db, socket, propertyName) {
  const email = getSocketEmail(socket);
  if (!email || typeof propertyName !== 'string') return;

  const prop = getProperty(propertyName);
  if (!prop) return;

  const playerRef = db.collection('players').doc(email);

  try {
    const result = await db.runTransaction(async (tx) => {
      const snap = await tx.get(playerRef);
      if (!snap.exists) return null;

      const player = snap.data();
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
        updatedPlayer: {
          ...player,
          balance: newBalance,
          ownedProperties: newOwned,
          propertyClaims: player.propertyClaims,
          hasActiveProperties: true,
          nextPropertyClaimTime: nextClaimTime,
          ...taxUpdates
        }
      };
    });

    if (!result || result.skip) return;

    const freezeAt = result.propertyTaxFreezeAt;
    if (result.nextClaimTime && !(freezeAt && Date.now() >= freezeAt)) {
      registerPlayer(email, result.nextClaimTime);
    } else {
      unregisterPlayer(email);
    }

    socket.emit('new-transaction', {
      amount: -result.cost,
      description: `Property Purchased: ${propertyName}`,
      balanceAfter: result.newBalance
    });
    socket.emit('update-stats', result.updatedPlayer);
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

  const cost = getUpgradeCost(propertyName, upgradeName);
  if (cost === undefined) return;

  const playerRef = db.collection('players').doc(email);

  try {
    const result = await db.runTransaction(async (tx) => {
      const snap = await tx.get(playerRef);
      if (!snap.exists) return null;

      let player = snap.data();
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
        updatedPlayer: {
          ...player,
          balance: newBalance,
          ownedUpgrades,
          propertyClaims: player.propertyClaims,
          nextPropertyClaimTime: nextClaimTime,
          ...taxUpdates
        }
      };
    });

    if (!result || result.skip) return;

    const freezeAt = result.propertyTaxFreezeAt;
    if (result.nextClaimTime && !(freezeAt && Date.now() >= freezeAt)) {
      registerPlayer(email, result.nextClaimTime);
    } else {
      unregisterPlayer(email);
    }

    if (result.overdueAward > 0) {
      if (result.historyEntries && result.historyEntries.length > 0) {
        let running = result.newBalance + result.cost - result.overdueAward;
        for (const entry of result.historyEntries) {
          running += entry.amount;
          socket.emit('new-transaction', {
            amount: entry.amount,
            description: entry.description,
            balanceAfter: running
          });
        }
      }
    }

    socket.emit('new-transaction', {
      amount: -result.cost,
      description: `Upgrade Purchased: ${upgradeName} on ${propertyName}`,
      balanceAfter: result.newBalance
    });
    socket.emit('update-stats', result.updatedPlayer);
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

  const playerRef = db.collection('players').doc(email);

  let result;
  try {
    result = await db.runTransaction(async (tx) => {
      const snap = await tx.get(playerRef);
      if (!snap.exists) return { error: 'player_not_found' };

      const player = snap.data();
      const available = getAvailableBalance(player);
      const payment = buildPaymentUpdates(player, available);

      if (payment.error) {
        return { error: payment.error };
      }

      const updates = {
        balance: admin.firestore.FieldValue.increment(payment.balanceDelta),
        propertyTaxUnpaidBill: payment.propertyTaxUnpaidBill,
        propertyTaxFreezeAt: payment.propertyTaxFreezeAt,
        propertyTaxTrailingAlreadyAdded: payment.propertyTaxTrailingAlreadyAdded,
        propertyTaxGraceIncomeSnapshot: payment.propertyTaxGraceIncomeSnapshot,
      };

      tx.update(playerRef, updates);

      const bill = Math.abs(payment.balanceDelta);
      const historyRef = playerRef.collection('transactions').doc();
      tx.set(historyRef, {
        amount: -bill,
        description: 'Property Tax Paid',
        balanceAfter: Math.round((player.balance || 0) - bill),
        timestamp: admin.firestore.FieldValue.serverTimestamp(),
        type: 'expense'
      });

      return {
        success: true,
        bill,
        newBalance: Math.round((player.balance || 0) - bill),
        displayName: player.displayName,
        propertyClaims: player.propertyClaims || [],
        ownedProperties: player.ownedProperties || []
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
      player_not_found: 'Player not found.'
    };
    socket.emit('error', { message: messages[result?.error] || 'Payment failed.' });
    return;
  }

  socket.emit('update-stats', {
    balance: result.newBalance,
    propertyTaxUnpaidBill: 0,
    propertyTaxFreezeAt: null
  });
  socket.emit('new-transaction', {
    amount: -result.bill,
    description: 'Property Tax Paid',
    balanceAfter: result.newBalance
  });

  const nextClaimTime = getEarliestNextClaimTime(
    result.propertyClaims,
    result.ownedProperties
  );
  if (nextClaimTime) {
    registerPlayer(email, nextClaimTime);
  } else {
    unregisterPlayer(email);
  }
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
    if (owned.length === 0) continue;

    const claims = Array.isArray(data.propertyClaims) ? data.propertyClaims : [];
    const earliest = getEarliestNextClaimTime(claims, owned);
    const freezeAt = data.propertyTaxFreezeAt;
    if (earliest && !(freezeAt && Date.now() >= freezeAt)) {
      registerPlayer(doc.id, earliest);
    }
  }
}

function startPropertyScheduler(db, schedulerDeps) {
  initPropertyService(schedulerDeps);
  // rebuild is expected to be called separately on startup
}

function stopPropertyScheduler() {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  pending.clear();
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