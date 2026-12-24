// ==================== HIT EXPIRY TIMERS ====================
// Each active hit gets its own timer that fires when the hit runs out. This
// replaces checking Firestore every 2 seconds for expired hits.
//
// - startHitExpiry() runs once when the server starts: it loads every active
//   hit and schedules it (hits that ran out while the server was down expire
//   straight away).
// - scheduleHitExpiry() is called when a hit is placed.
// - cancelHitExpiry() is called when a hit is claimed.

const admin = require('firebase-admin');
const { prepareForClient } = require('./utils');

const MAX_TIMEOUT_MS = 2147483647; // longest delay setTimeout accepts (~24.8 days)
const RETRY_DELAY_MS = 30 * 1000;  // retry a failed expiry after 30 seconds

const timers = new Map(); // hitId -> timeout
let deps = null;          // { db, io, onlineSockets }

function scheduleHitExpiry(hitId, endTime) {
  if (!hitId || typeof endTime !== 'number') return;
  cancelHitExpiry(hitId);

  const delay = Math.max(0, endTime - Date.now());
  // Very long hits wait in steps, because setTimeout can't wait longer than ~24.8 days.
  const timeout = setTimeout(() => {
    timers.delete(hitId);
    if (Date.now() < endTime) {
      scheduleHitExpiry(hitId, endTime);
    } else {
      expireHit(hitId, endTime);
    }
  }, Math.min(delay, MAX_TIMEOUT_MS));

  timers.set(hitId, timeout);
}

function cancelHitExpiry(hitId) {
  const timeout = timers.get(hitId);
  if (timeout) {
    clearTimeout(timeout);
    timers.delete(hitId);
  }
}

// Ends the hit and refunds the poster, in one transaction. Does nothing if the
// hit is gone or was already claimed. No refund if the character who placed it
// has died (posterDied is set when they start a new life, see bounties.js).
async function expireHit(hitId, endTime) {
  if (!deps) return;
  const { db, io, onlineSockets } = deps;

  try {
    const hitRef = db.collection('hitlist').doc(hitId);

    const result = await db.runTransaction(async (tx) => {
      const hitSnap = await tx.get(hitRef);
      if (!hitSnap.exists) return null;
      const hit = hitSnap.data();
      if (hit.active !== true) return null;

      const posterRef = db.collection('players').doc(hit.posterEmail);
      const posterSnap = await tx.get(posterRef);

      tx.update(hitRef, { active: false });
      const refunded = posterSnap.exists && !posterSnap.data().dead && !hit.posterDied;
      if (refunded) {
        tx.update(posterRef, { balance: admin.firestore.FieldValue.increment(hit.reward) });
      }
      return { hit, posterRef, refunded };
    });

    if (!result) return;
    const { hit, posterRef, refunded } = result;

    if (refunded) {
      console.log(`[HITLIST] Refunded $${hit.reward} to ${hit.posterEmail} for expired hit on ${hit.target}`);

      // Notify the poster if they are online
      let posterSocket = null;
      for (const s of onlineSockets.values()) {
        if (s.data?.email === hit.posterEmail) { posterSocket = s; break; }
      }
      if (posterSocket) {
        const updated = await posterRef.get();
        posterSocket.emit('hit-expired', { target: hit.target, reward: hit.reward });
        if (updated.exists) posterSocket.emit('update-stats', prepareForClient(updated.data()));
      }
    }

    io.emit('hitlist-update'); // Refresh everyone's hitlist
  } catch (err) {
    console.error(`[HITLIST] Failed to expire hit ${hitId}, retrying soon:`, err);
    const retry = setTimeout(() => {
      timers.delete(hitId);
      expireHit(hitId, endTime);
    }, RETRY_DELAY_MS);
    timers.set(hitId, retry);
  }
}

// Load every active hit and schedule it. Call once at server start.
async function startHitExpiry(db, { io, onlineSockets }) {
  deps = { db, io, onlineSockets };

  const snap = await db.collection('hitlist').where('active', '==', true).get();
  for (const doc of snap.docs) {
    const endTime = doc.data().endTime;
    if (typeof endTime === 'number') scheduleHitExpiry(doc.id, endTime);
  }
  console.log(`[HITLIST] Scheduled expiry for ${snap.size} active hit(s)`);
}

module.exports = { startHitExpiry, scheduleHitExpiry, cancelHitExpiry };
