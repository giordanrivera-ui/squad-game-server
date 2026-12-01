/**
 * PropertyService – database mutations + passive income scheduler.
 *
 * Compatible with:
 *   - properties/index.js façade
 *     handleBuyProperty(db, socket, propertyName)
 *     handleBuyUpgrade(db, socket, propertyName, upgradeName)
 *     handleClaimIncome(db, socket)
 *   - PropertyCalculator.js (PROPERTIES as array, calculateClaimAward(player, now))
 *   - constants.js
 *   - utils.js freeze / balance / bookkeeping helpers
 *
 * Property income history policy:
 *   - No Bookkeeping            → no history documents
 *   - Basic Bookkeeping         → cluster by dueTime within 60s, description "Property Income"
 *   - Advanced Bookkeeping      → one named line per property ("Property Income (Micropod)")
 *                                 unless more than ADVANCED_PROPERTY_HISTORY_CAP properties
 *                                 paid in one run, then a single summary
 */

const admin = require('firebase-admin');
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


function withEstateRates(player, now = Date.now()) {
  const claims = Array.isArray(player.propertyClaims) ? player.propertyClaims : [];
  const owned = Array.isArray(player.ownedProperties) ? player.ownedProperties : [];
  const ownedUpgrades = player.ownedUpgrades || {};
  let changed = false;

  const next = claims.map(claim => {
    if (!owned.includes(claim.name)) return claim;

    const lastClaim = claim.lastClaim || 0;
    // Already payable. Leave the old price tag alone.
    if (now - lastClaim >= CLAIM_INTERVAL_MS) return claim;

    const stamp = getRateStamp(claim.name, ownedUpgrades[claim.name] || [], player, now);
    if (claim.rate !== stamp.rate || claim.rateRaw !== stamp.rateRaw) changed = true;
    return { ...claim, rate: stamp.rate, rateRaw: stamp.rateRaw };
  });

  return { claims: next, changed };
}

// ─── In-memory scheduler state ───────────────────────────────────────
const pending = new Map();       // email → nextClaimTime
const processing = new Set();    // emails currently being processed
let timer = null;
let deps = null;                 // { db, onlineSockets }

const MAX_CONCURRENCY = 15;

// ─── Bookkeeping policy ──────────────────────────────────────────────
/**
 * Build history documents for a property-income claim.
 * Returns [{ amount, description }, ...]. Empty if the player has no bookkeeping.
 *
 * Grouping only looks at properties awarded in THIS run.
 * It does not merge with previously written history documents.
 */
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

// ─── Init ────────────────────────────────────────────────────────────
function initPropertyService(schedulerDeps) {
  deps = schedulerDeps || deps;
}

// ─── Scheduler core ──────────────────────────────────────────────────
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

      const player = snap.data();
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

      // Pay overdue checks at the price tag already written down.
      const awarded = calculateClaimAward(player, now);

      // Only after that, rewrite tags that are still counting down.
      player.propertyClaims = awarded.updatedClaims;
      const restamped = withEstateRates(player, now);
      const claimsToSave = restamped.claims;

      const totalAward = awarded.totalAward;
      const details = awarded.details;
      const nextClaimTime = getEarliestNextClaimTime(claimsToSave, owned);

      // Nothing is due. Still save the new tag on the countdown that has not finished.
      if (totalAward <= 0) {
        if (restamped.changed) {
          tx.update(playerRef, { propertyClaims: claimsToSave });
        }
        return {
          award: 0,
          nextClaimTime,
          displayName: player.displayName,
          email,
          historyEntries: [],
          propertyClaims: claimsToSave,
          hasActiveProperties: true,
          newBalance: Math.round(player.balance || 0)
        };
      }

      const updates = {
        propertyClaims: claimsToSave,
        hasActiveProperties: true,
        nextPropertyClaimTime: nextClaimTime,
        balance: admin.firestore.FieldValue.increment(totalAward)
      };

      tx.update(playerRef, updates);

      const historyEntries = buildPropertyIncomeHistory(details || [], player);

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
        propertyClaims: claimsToSave,
        hasActiveProperties: true
      };
    });

    if (!result) return;

    if (result.nextClaimTime) {
      registerPlayer(email, result.nextClaimTime);
    } else {
      pending.delete(email);
    }

    if (onlineSockets && (result.award > 0 || result.propertyClaims)) {
      const socket = getOnlineSocket(onlineSockets, result.displayName, email);
      if (socket) {
        socket.emit('update-stats', {
          balance: result.newBalance,
          propertyClaims: result.propertyClaims,
          nextPropertyClaimTime: result.nextClaimTime,
          hasActiveProperties: result.hasActiveProperties === true
        });

        if (result.award > 0 && result.historyEntries && result.historyEntries.length > 0) {
          let running = (result.newBalance || 0) - result.award;
          for (const entry of result.historyEntries) {
            running += entry.amount;
            socket.emit('new-transaction', {
              amount: entry.amount,
              description: entry.description,
              balanceAfter: running
            });
          }
        }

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

// ─── Startup / rebuild / stop ────────────────────────────────────────
async function rebuildPropertyScheduler(db) {
  console.log('[Properties] Rebuilding scheduler from active properties...');
  pending.clear();

  try {
    const snapshot = await db.collection('players')
      .where('hasActiveProperties', '==', true)
      .select('propertyClaims', 'ownedProperties', 'nextPropertyClaimTime')
      .get();

    let batch = db.batch();
    let batchCount = 0;
    let fixed = 0;
    let active = 0;

    for (const doc of snapshot.docs) {
      const data = doc.data();
      const owned = Array.isArray(data.ownedProperties) ? data.ownedProperties : [];
      const claims = Array.isArray(data.propertyClaims) ? data.propertyClaims : [];
      const correctTime = owned.length > 0 ? getEarliestNextClaimTime(claims, owned) : null;

      if (owned.length > 0 && correctTime) {
        pending.set(doc.id, correctTime);
        active++;

        if (data.hasActiveProperties !== true || data.nextPropertyClaimTime !== correctTime) {
          batch.update(doc.ref, {
            hasActiveProperties: true,
            nextPropertyClaimTime: correctTime
          });
          fixed++;
          batchCount++;
        }
      } else {
        batch.update(doc.ref, {
          hasActiveProperties: false,
          nextPropertyClaimTime: null
        });
        fixed++;
        batchCount++;
      }

      if (batchCount >= 400) {
        await batch.commit();
        batch = db.batch();
        batchCount = 0;
      }
    }

    if (batchCount > 0) {
      await batch.commit();
    }

    console.log(`[Properties] Rebuilt: ${active} active player(s), fixed ${fixed} flag(s).`);
    scheduleNext();
  } catch (err) {
    console.error('[Properties] rebuildPropertyScheduler error:', err.message || err);
  }
}

function startPropertyScheduler(db, schedulerDeps) {
  deps = { ...(schedulerDeps || {}), db };
  scheduleNext();
  console.log('[Properties] Event-driven property income scheduler started');
}

function stopPropertyScheduler() {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  pending.clear();
  processing.clear();
  console.log('[Properties] Scheduler stopped');
}

/**
 * Instant catch-up on login / reconnect.
 * Signature matches index.js / server.js:
 *   processOverduePropertiesForPlayer(db, email, onlineSockets)
 */
async function processOverduePropertiesForPlayer(db, email, onlineSockets) {
  if (!email) return;

  if (!deps) {
    deps = { db, onlineSockets };
  } else {
    deps.db = db;
    if (onlineSockets) deps.onlineSockets = onlineSockets;
  }

  try {
    const doc = await db.collection('players').doc(email)
      .select('hasActiveProperties', 'nextPropertyClaimTime', 'propertyClaims', 'ownedProperties')
      .get();

    if (!doc.exists) return;

    const data = doc.data();
    const owned = Array.isArray(data.ownedProperties) ? data.ownedProperties : [];

    if (owned.length === 0) {
      if (data.hasActiveProperties || data.nextPropertyClaimTime != null) {
        await doc.ref.update({
          hasActiveProperties: false,
          nextPropertyClaimTime: null
        }).catch(() => {});
      }
      pending.delete(email);
      return;
    }

    const claims = Array.isArray(data.propertyClaims) ? data.propertyClaims : [];
    const earliest = getEarliestNextClaimTime(claims, owned);
    const now = Date.now();

    registerPlayer(email, earliest);

    if (earliest && earliest <= now) {
      await processPlayerPropertyIncome(email, now);
    } else {
      await restampPlayerEstateRates(db, email, onlineSockets);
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

// ─── Purchase / upgrade handlers ─────────────────────────────────────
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
      const stamp = getRateStamp(propertyName, [], player, now);
      const newOwned = [...(player.ownedProperties || []), propertyName];
      const newClaims = [...(player.propertyClaims || []), {
        name: propertyName,
        lastClaim: now,
        rate: stamp.rate,
        rateRaw: stamp.rateRaw
      }];
      const nextClaimTime = getEarliestNextClaimTime(newClaims, newOwned);
      const newBalance = (player.balance || 0) - prop.cost;

      const updates = {
        balance: admin.firestore.FieldValue.increment(-prop.cost),
        ownedProperties: newOwned,
        propertyClaims: newClaims,
        hasActiveProperties: true,
        nextPropertyClaimTime: nextClaimTime
      };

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
        updatedPlayer: {
          ...player,
          balance: newBalance,
          ownedProperties: newOwned,
          propertyClaims: newClaims,
          hasActiveProperties: true,
          nextPropertyClaimTime: nextClaimTime
        }
      };
    });

    if (!result || result.skip) return;

    registerPlayer(email, result.nextClaimTime);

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

      const player = snap.data();
      const wasCleaned = cleanupExpiredCrimeFreeze(player);

      const validation = validateBuyUpgrade(player, propertyName, upgradeName);
      if (validation) return { skip: true };

      const available = getAvailableBalance(player);
      if (available < cost) {
        throw new Error('Not enough money (some funds may be temporarily frozen)');
      }

      const now = Date.now();

      // Complete intervals already due pay the old stored rate first.
      const settled = settleOverdueForProperty(player, propertyName, now);
      const overdueAward = settled.award || 0;
      player.propertyClaims = settled.claims;

      const ownedUpgrades = { ...(player.ownedUpgrades || {}) };
      const list = Array.isArray(ownedUpgrades[propertyName]) ? ownedUpgrades[propertyName] : [];
      ownedUpgrades[propertyName] = [...list, upgradeName];
      player.ownedUpgrades = ownedUpgrades;

      // In-progress interval is rewritten to base + upgrades + estate.
      const restamped = withEstateRates(player, now);
      player.propertyClaims = restamped.claims;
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
        nextPropertyClaimTime: nextClaimTime
      };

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
        updatedPlayer: {
          ...player,
          balance: newBalance,
          ownedUpgrades,
          propertyClaims: player.propertyClaims,
          nextPropertyClaimTime: nextClaimTime
        }
      };
    });

    if (!result || result.skip) return;

    if (result.nextClaimTime) {
      registerPlayer(email, result.nextClaimTime);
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
      socket.emit('income-claimed', { amount: result.overdueAward });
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

  if (!deps) {
    deps = { db, onlineSockets: null };
  } else {
    deps.db = db;
  }

  await processPlayerPropertyIncome(email, Date.now());
}

class PropertyService {
  buyProperty(db, socket, propertyName) {
    return buyProperty(db, socket, propertyName);
  }
  buyUpgrade(db, socket, propertyName, upgradeName) {
    return buyUpgrade(db, socket, propertyName, upgradeName);
  }
  claimIncome(db, socket) {
    return claimIncome(db, socket);
  }
}

const propertyService = new PropertyService();

module.exports = {
  PropertyService,
  propertyService,

  rebuildPropertyScheduler,
  startPropertyScheduler,
  stopPropertyScheduler,
  processOverduePropertiesForPlayer,
  registerPlayer,
  unregisterPlayer,
  updatePlayerInPropertyScheduler: registerPlayer,
  initPropertyService,

  _pending: () => pending,
  _processing: () => processing,
  _processPlayerPropertyIncome: processPlayerPropertyIncome,
  _buildPropertyIncomeHistory: buildPropertyIncomeHistory,
  restampPlayerEstateRates,
  withEstateRates
};