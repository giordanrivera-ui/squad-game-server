'use strict';

const admin = require('firebase-admin');
const { hasAdvancedBookkeeping } = require('../../utils');

const BUFFER_FLUSH_MS = 20_000;   // 20 seconds
const BUFFER_MAX_SIZE = 8;        // force flush after this many entries

/**
 * In-memory buffer:
 * ownerEmail → { entries: Array, timeoutId: NodeJS.Timeout | null }
 */
const buffers = new Map();

/**
 * Add an income entry to the owner's buffer.
 * Starts / resets a debounce timer.
 */
function bufferHospitalIncome(db, ownerEmail, amount, description, hospitalDocId, onlineSockets = null) {
  if (!ownerEmail || typeof amount !== 'number' || amount <= 0) return;

  let buf = buffers.get(ownerEmail);
  if (!buf) {
    buf = { entries: [], timeoutId: null };
    buffers.set(ownerEmail, buf);
  }

  buf.entries.push({
    amount,
    description,
    hospitalDocId,
    timestamp: Date.now()
  });

  // Force flush if buffer is large
  if (buf.entries.length >= BUFFER_MAX_SIZE) {
    flushHospitalIncomeBuffer(db, ownerEmail, onlineSockets);
    return;
  }

  // Debounce timer
  if (buf.timeoutId) clearTimeout(buf.timeoutId);
  buf.timeoutId = setTimeout(() => {
    flushHospitalIncomeBuffer(db, ownerEmail, onlineSockets);
  }, BUFFER_FLUSH_MS);
}

/**
 * Flush the buffer for one owner.
 * Writes either individual entries (Advanced Bookkeeping) or one summary.
 * Also emits live new-transaction events if the owner is online.
 */
async function flushHospitalIncomeBuffer(db, ownerEmail, onlineSockets = null) {
  const buf = buffers.get(ownerEmail);
  if (!buf || buf.entries.length === 0) {
    buffers.delete(ownerEmail);
    return;
  }

  // Prevent double-flush
  if (buf.timeoutId) clearTimeout(buf.timeoutId);
  buffers.delete(ownerEmail);

  const entries = buf.entries;
  const totalAmount = entries.reduce((sum, e) => sum + e.amount, 0);

  try {
    const ownerRef = db.collection('players').doc(ownerEmail);

    let finalBalance = 0;
    let eventsToEmit = [];

    await db.runTransaction(async (tx) => {
      const snap = await tx.get(ownerRef);
      if (!snap.exists) return;

      const owner = snap.data();
      const hasAdvanced = hasAdvancedBookkeeping(owner);
      const currentBalance = owner.balance || 0;
      finalBalance = currentBalance;

      if (hasAdvanced || entries.length === 1) {
        // Detailed entries
        let running = currentBalance - totalAmount; // approximate start
        for (const entry of entries) {
          running += entry.amount;
          const txRef = ownerRef.collection('transactions').doc();
          tx.set(txRef, {
            amount: entry.amount,
            description: entry.description,
            balanceAfter: running,
            timestamp: admin.firestore.FieldValue.serverTimestamp()
          });
          eventsToEmit.push({
            amount: entry.amount,
            description: entry.description,
            balanceAfter: running
          });
        }
      } else {
        // Single summarised entry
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

    // Live push to owner if online
    if (onlineSockets && eventsToEmit.length > 0) {
      // We need the displayName – do a quick read (acceptable because flush is rare)
      const ownerSnap = await ownerRef.get();
      if (ownerSnap.exists) {
        const displayName = ownerSnap.data().displayName;
        const socket = displayName ? onlineSockets.get(displayName) : null;
        if (socket) {
          for (const ev of eventsToEmit) {
            socket.emit('new-transaction', ev);
          }
          // Also refresh stats so balance is confirmed
          socket.emit('update-stats', ownerSnap.data());
        }
      }
    }

    console.log(
      `[HOSPITAL INCOME BUFFER] Flushed ${entries.length} entries ($${totalAmount}) for ${ownerEmail}`
    );
  } catch (err) {
    console.error(`[HOSPITAL INCOME BUFFER] Failed to flush for ${ownerEmail}:`, err);
  }
}

/**
 * Force-flush (or just clear) a specific owner.
 * Call this on hospital release.
 */
async function flushOrClearBufferForOwner(db, ownerEmail, onlineSockets = null) {
  if (buffers.has(ownerEmail)) {
    await flushHospitalIncomeBuffer(db, ownerEmail, onlineSockets);
  }
}

function clearBufferForOwner(ownerEmail) {
  const buf = buffers.get(ownerEmail);
  if (buf?.timeoutId) clearTimeout(buf.timeoutId);
  buffers.delete(ownerEmail);
}

/**
 * Best-effort flush of everything (call from graceful shutdown)
 */
async function flushAllBuffers(db, onlineSockets = null) {
  const emails = [...buffers.keys()];
  for (const email of emails) {
    await flushHospitalIncomeBuffer(db, email, onlineSockets);
  }
}

module.exports = {
  bufferHospitalIncome,
  flushHospitalIncomeBuffer,
  flushOrClearBufferForOwner,
  clearBufferForOwner,
  flushAllBuffers
};