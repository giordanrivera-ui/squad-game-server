'use strict';

const admin = require('firebase-admin');
const { hasAdvancedBookkeeping, prepareForClient } = require('../../utils');
const { redisClient } = require('../../redis'); // adjust path if needed

const BUFFER_FLUSH_MS = 20_000;
const BUFFER_MAX_SIZE = 8;
const REDIS_PREFIX = 'hospital:income:buffer:';

/**
 * In-memory only for timers + quick access.
 * Actual entries live in Redis so they survive crashes/restarts.
 */
const timers = new Map(); // ownerEmail → timeoutId

// Atomic LRANGE + DEL so concurrent RPUSH cannot lose entries
const ATOMIC_DRAIN_SCRIPT = `
  local key = KEYS[1]
  local items = redis.call('LRANGE', key, 0, -1)
  if #items > 0 then
    redis.call('DEL', key)
  end
  return items
`;

function redisKey(ownerEmail) {
  return `${REDIS_PREFIX}${ownerEmail}`;
}

/**
 * Write a single income entry directly to Firestore.
 * Used as a fallback when Redis is unavailable.
 */
async function writeSingleIncomeEntry(db, ownerEmail, entry, onlineSockets = null) {
  try {
    const ownerRef = db.collection('players').doc(ownerEmail);
    let eventsToEmit = [];

    await db.runTransaction(async (tx) => {
      const snap = await tx.get(ownerRef);
      if (!snap.exists) return;

      const owner = snap.data();
      const currentBalance = owner.balance || 0;
      const balanceAfter = entry.balanceAfter ?? currentBalance;

      const txRef = ownerRef.collection('transactions').doc();
      tx.set(txRef, {
        amount: entry.amount,
        description: entry.description,
        balanceAfter,
        timestamp: admin.firestore.FieldValue.serverTimestamp()
      });

      eventsToEmit.push({
        amount: entry.amount,
        description: entry.description,
        balanceAfter
      });
    });

    // Notify if online
    if (onlineSockets && eventsToEmit.length > 0) {
      const ownerSnap = await ownerRef.get();
      if (ownerSnap.exists) {
        const displayName = ownerSnap.data().displayName;
        const socket = displayName ? onlineSockets.get(displayName) : null;
        if (socket) {
          const ownerData = ownerSnap.data();
          const includeTs = hasAdvancedBookkeeping(ownerData);
          for (const ev of eventsToEmit) {
            if (includeTs) ev.timestamp = Date.now();
            socket.emit('new-transaction', ev);
          }
          socket.emit('update-stats', prepareForClient(ownerData));
        }
      }
    }

    console.log(`[HOSPITAL INCOME BUFFER] Wrote single entry directly for ${ownerEmail} (Redis fallback)`);
  } catch (err) {
    console.error(`[HOSPITAL INCOME BUFFER] Direct write also failed for ${ownerEmail}:`, err);
  }
}

/**
 * @param {number} knownBalanceAfter - the owner's balance immediately after this credit
 */
async function bufferHospitalIncome(
  db,
  ownerEmail,
  amount,
  description,
  hospitalDocId,
  onlineSockets = null,
  knownBalanceAfter = null
) {
  if (!ownerEmail || typeof amount !== 'number' || amount <= 0) return;

  const entry = {
    amount,
    description,
    hospitalDocId,
    timestamp: Date.now(),
    balanceAfter: knownBalanceAfter // historically accurate at credit time
  };

  const key = redisKey(ownerEmail);

  try {
    await redisClient.rPush(key, JSON.stringify(entry));

    const len = await redisClient.lLen(key);

    if (len >= BUFFER_MAX_SIZE) {
      await flushHospitalIncomeBuffer(db, ownerEmail, onlineSockets);
      return;
    }

    // Debounce
    if (timers.has(ownerEmail)) clearTimeout(timers.get(ownerEmail));
    const id = setTimeout(() => {
      flushHospitalIncomeBuffer(db, ownerEmail, onlineSockets).catch(err =>
        console.error('[HOSPITAL INCOME BUFFER] timer flush failed', err)
      );
    }, BUFFER_FLUSH_MS);
    timers.set(ownerEmail, id);
  } catch (err) {
    console.error(`[HOSPITAL INCOME BUFFER] Redis write failed for ${ownerEmail}, writing directly:`, err);
    // Fallback: write the single entry immediately so history is not lost
    await writeSingleIncomeEntry(db, ownerEmail, entry, onlineSockets);
  }
}

async function flushHospitalIncomeBuffer(db, ownerEmail, onlineSockets = null) {
  const key = redisKey(ownerEmail);

  // Clear timer
  if (timers.has(ownerEmail)) {
    clearTimeout(timers.get(ownerEmail));
    timers.delete(ownerEmail);
  }

  // Atomically drain the list (LRANGE + DEL in one Redis operation)
  const raw = await redisClient.eval(ATOMIC_DRAIN_SCRIPT, {
    keys: [key]
  });

  if (!raw || raw.length === 0) {
    return;
  }

  const entries = raw.map(s => JSON.parse(s));
  const totalAmount = entries.reduce((sum, e) => sum + e.amount, 0);

  try {
    const ownerRef = db.collection('players').doc(ownerEmail);
    let eventsToEmit = [];

    await db.runTransaction(async (tx) => {
      const snap = await tx.get(ownerRef);
      if (!snap.exists) return;

      const owner = snap.data();
      const hasAdvanced = hasAdvancedBookkeeping(owner);
      const currentBalance = owner.balance || 0;

      if (hasAdvanced || entries.length === 1) {
        for (const entry of entries) {
          const txRef = ownerRef.collection('transactions').doc();
          tx.set(txRef, {
            amount: entry.amount,
            description: entry.description,
            balanceAfter: entry.balanceAfter ?? currentBalance, // prefer the captured value
            timestamp: admin.firestore.FieldValue.serverTimestamp()
          });
          eventsToEmit.push({
            amount: entry.amount,
            description: entry.description,
            balanceAfter: entry.balanceAfter ?? currentBalance
          });
        }
      } else {
        const txRef = ownerRef.collection('transactions').doc();
        tx.set(txRef, {
          amount: totalAmount,
          description: `Private Hospital income (${entries.length} services)`,
          balanceAfter: currentBalance,
          timestamp: admin.firestore.FieldValue.serverTimestamp()
        });
        eventsToEmit.push({
          amount: totalAmount,
          description: `Private Hospital income (${entries.length} services)`,
          balanceAfter: currentBalance
        });
      }
    });

    // Notify if online
    if (onlineSockets && eventsToEmit.length > 0) {
      const ownerSnap = await ownerRef.get();
      if (ownerSnap.exists) {
        const displayName = ownerSnap.data().displayName;
        const socket = displayName ? onlineSockets.get(displayName) : null;
        if (socket) {
          const ownerData = ownerSnap.data();
          const includeTs = hasAdvancedBookkeeping(ownerData);
          for (const ev of eventsToEmit) {
            if (includeTs) ev.timestamp = Date.now();
            socket.emit('new-transaction', ev);
          }
          socket.emit('update-stats', prepareForClient(ownerData));
        }
      }
    }

    console.log(`[HOSPITAL INCOME BUFFER] Flushed ${entries.length} entries ($${totalAmount}) for ${ownerEmail}`);
  } catch (err) {
    console.error(`[HOSPITAL INCOME BUFFER] Failed to flush for ${ownerEmail}:`, err);
    // Put the entries back so they are not lost
    if (entries.length) {
      try {
        const restored = entries.map(e => JSON.stringify(e));
        await redisClient.rPush(key, ...restored);
        // Re-arm timer
        const id = setTimeout(() => {
          flushHospitalIncomeBuffer(db, ownerEmail, onlineSockets).catch(() => {});
        }, 5_000);
        timers.set(ownerEmail, id);
      } catch (restoreErr) {
        console.error(`[HOSPITAL INCOME BUFFER] Failed to restore entries for ${ownerEmail}, writing them directly:`, restoreErr);
        // Last resort: write each entry directly so they are not lost
        for (const entry of entries) {
          await writeSingleIncomeEntry(db, ownerEmail, entry, onlineSockets);
        }
      }
    }
  }
}

/**
 * Flush only the entries that belong to a specific hospital.
 * Entries for other hospitals owned by the same player are put back into Redis.
 * Safe to call after a successful release.
 */
async function flushHospitalIncomeBufferForHospital(
  db,
  ownerEmail,
  hospitalDocId,
  onlineSockets = null
) {
  if (!ownerEmail || !hospitalDocId) return;

  const key = redisKey(ownerEmail);

  // Clear any pending debounce timer (we are flushing now)
  if (timers.has(ownerEmail)) {
    clearTimeout(timers.get(ownerEmail));
    timers.delete(ownerEmail);
  }

  const raw = await redisClient.eval(ATOMIC_DRAIN_SCRIPT, {
    keys: [key]
  });

  if (!raw || raw.length === 0) return;

  const allEntries = raw.map(s => JSON.parse(s));
  const toFlush = [];
  const toKeep = [];

  for (const entry of allEntries) {
    if (entry.hospitalDocId === hospitalDocId) {
      toFlush.push(entry);
    } else {
      toKeep.push(entry);
    }
  }

  // Put the other hospitals' entries back immediately so they are not lost
  if (toKeep.length > 0) {
    try {
      const restored = toKeep.map(e => JSON.stringify(e));
      await redisClient.rPush(key, ...restored);
      // Re-arm the normal debounce timer if anything remains
      const id = setTimeout(() => {
        flushHospitalIncomeBuffer(db, ownerEmail, onlineSockets).catch(() => {});
      }, BUFFER_FLUSH_MS);
      timers.set(ownerEmail, id);
    } catch (restoreErr) {
      console.error(`[HOSPITAL INCOME BUFFER] Failed to restore non-matching entries for ${ownerEmail}:`, restoreErr);
      // Last resort: write them directly so they are not lost
      for (const entry of toKeep) {
        await writeSingleIncomeEntry(db, ownerEmail, entry, onlineSockets);
      }
    }
  }

  if (toFlush.length === 0) return;

  // Write only the matching entries (same logic as the normal flush)
  const totalAmount = toFlush.reduce((sum, e) => sum + e.amount, 0);

  try {
    const ownerRef = db.collection('players').doc(ownerEmail);
    let eventsToEmit = [];

    await db.runTransaction(async (tx) => {
      const snap = await tx.get(ownerRef);
      if (!snap.exists) return;

      const owner = snap.data();
      const hasAdvanced = hasAdvancedBookkeeping(owner);
      const currentBalance = owner.balance || 0;

      if (hasAdvanced || toFlush.length === 1) {
        for (const entry of toFlush) {
          const txRef = ownerRef.collection('transactions').doc();
          tx.set(txRef, {
            amount: entry.amount,
            description: entry.description,
            balanceAfter: entry.balanceAfter ?? currentBalance,
            timestamp: admin.firestore.FieldValue.serverTimestamp()
          });
          eventsToEmit.push({
            amount: entry.amount,
            description: entry.description,
            balanceAfter: entry.balanceAfter ?? currentBalance
          });
        }
      } else {
        const txRef = ownerRef.collection('transactions').doc();
        tx.set(txRef, {
          amount: totalAmount,
          description: `Private Hospital income (${toFlush.length} services)`,
          balanceAfter: currentBalance,
          timestamp: admin.firestore.FieldValue.serverTimestamp()
        });
        eventsToEmit.push({
          amount: totalAmount,
          description: `Private Hospital income (${toFlush.length} services)`,
          balanceAfter: currentBalance
        });
      }
    });

    if (onlineSockets && eventsToEmit.length > 0) {
      const ownerSnap = await ownerRef.get();
      if (ownerSnap.exists) {
        const displayName = ownerSnap.data().displayName;
        const socket = displayName ? onlineSockets.get(displayName) : null;
        if (socket) {
          const ownerData = ownerSnap.data();
          const includeTs = hasAdvancedBookkeeping(ownerData);
          for (const ev of eventsToEmit) {
            if (includeTs) ev.timestamp = Date.now();
            socket.emit('new-transaction', ev);
          }
          socket.emit('update-stats', prepareForClient(ownerData));
        }
      }
    }

    console.log(
      `[HOSPITAL INCOME BUFFER] Flushed ${toFlush.length} entries ($${totalAmount}) for hospital ${hospitalDocId} / ${ownerEmail}`
    );
  } catch (err) {
    console.error(`[HOSPITAL INCOME BUFFER] Failed to flush hospital ${hospitalDocId} for ${ownerEmail}:`, err);
    // Put the matching entries back so they are not lost
    try {
      const restored = toFlush.map(e => JSON.stringify(e));
      await redisClient.rPush(key, ...restored);
      const id = setTimeout(() => {
        flushHospitalIncomeBuffer(db, ownerEmail, onlineSockets).catch(() => {});
      }, 5_000);
      timers.set(ownerEmail, id);
    } catch (restoreErr) {
      console.error(`[HOSPITAL INCOME BUFFER] Failed to restore matching entries, writing directly:`, restoreErr);
      for (const entry of toFlush) {
        await writeSingleIncomeEntry(db, ownerEmail, entry, onlineSockets);
      }
    }
  }
}

async function flushOrClearBufferForOwner(db, ownerEmail, onlineSockets = null) {
  await flushHospitalIncomeBuffer(db, ownerEmail, onlineSockets);
}

function clearBufferForOwner(ownerEmail) {
  if (timers.has(ownerEmail)) {
    clearTimeout(timers.get(ownerEmail));
    timers.delete(ownerEmail);
  }
  redisClient.del(redisKey(ownerEmail)).catch(() => {});
}

async function flushAllBuffers(db, onlineSockets = null) {
  const keys = await redisClient.keys(`${REDIS_PREFIX}*`);
  for (const key of keys) {
    const ownerEmail = key.slice(REDIS_PREFIX.length);
    await flushHospitalIncomeBuffer(db, ownerEmail, onlineSockets);
  }
}

/**
 * Call once on server startup to recover any buffers left from a previous crash.
 */
async function recoverPendingBuffers(db, onlineSockets = null) {
  const keys = await redisClient.keys(`${REDIS_PREFIX}*`);
  for (const key of keys) {
    const ownerEmail = key.slice(REDIS_PREFIX.length);
    // Schedule a near-term flush
    setTimeout(() => {
      flushHospitalIncomeBuffer(db, ownerEmail, onlineSockets).catch(() => {});
    }, 2_000);
  }
  if (keys.length) {
    console.log(`[HOSPITAL INCOME BUFFER] Recovered ${keys.length} pending buffer(s)`);
  }
}

module.exports = {
  bufferHospitalIncome,
  flushHospitalIncomeBuffer,
  flushHospitalIncomeBufferForHospital,
  flushOrClearBufferForOwner,
  clearBufferForOwner,
  flushAllBuffers,
  recoverPendingBuffers
};
