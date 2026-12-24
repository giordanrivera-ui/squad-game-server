// bounties.js
/**
 * Placing bounties (hits). Stored in hitlist/<id>:
 *   { target, posterEmail, reward, endTime, active, posterDied }
 *
 * - A bounty can only be placed on another player who exists and is alive.
 * - If it runs out, the poster gets the money back (hitlistExpiry.js), but only if
 *   the character who placed it is still alive. Otherwise a bounty could carry money
 *   into the poster's next life.
 * - Whoever kills the target gets the reward (combat.js), even if the poster died.
 */

const { getAvailableBalance, cleanupExpiredCrimeFreeze, hasAdvancedBookkeeping, logTransaction, prepareForClient } = require('./utils');
const { scheduleHitExpiry } = require('./hitlistExpiry');

const MIN_BOUNTY = 1000;
const MIN_DURATION_MS = 5 * 60 * 1000;

class BountyError extends Error {}

async function placeBounty(db, socket, email, { target, reward, durationMs }) {
  const found = await db.collection('players').where('displayName', '==', target).limit(1).get();
  if (found.empty) throw new BountyError('That player does not exist.');
  const targetRef = found.docs[0].ref;
  if (found.docs[0].id === email) throw new BountyError('You cannot place a bounty on yourself.');

  const posterRef = db.collection('players').doc(email);
  const hitRef = db.collection('hitlist').doc();
  const endTime = Date.now() + durationMs;
  const description = `Bounty Placed on ${target}`;

  // One step, so several bounties at once can't spend the same money.
  const poster = await db.runTransaction(async (t) => {
    const p = (await t.get(posterRef)).data();
    const targetPlayer = (await t.get(targetRef)).data();
    if (!p || p.dead || !p.displayName) throw new BountyError('You cannot place a bounty right now.');
    if (!targetPlayer || targetPlayer.dead || targetPlayer.displayName !== target) {
      throw new BountyError('That player is already dead.');
    }
    cleanupExpiredCrimeFreeze(p);
    if (getAvailableBalance(p) < reward) {
      throw new BountyError('Not enough money for the bounty (some funds may be temporarily frozen)');
    }

    await logTransaction(socket, -reward, description, p, posterRef, t);
    p.balance -= reward;
    t.update(posterRef, { balance: p.balance });
    t.set(hitRef, { target, posterEmail: email, reward, endTime, active: true });
    return p;
  });

  scheduleHitExpiry(hitRef.id, endTime);
  return { poster, description };
}

// data: { target, reward, durationDays }. Despite its name, durationDays is in minutes.
async function handlePlaceHit(db, io, socket, data) {
  const email = socket.data.email;
  if (!email || typeof data?.target !== 'string' || !data.target
      || !Number.isSafeInteger(data.reward) || data.reward < MIN_BOUNTY) {
    socket.emit('hit-result', { success: false, message: 'Invalid hit details.' });
    return;
  }
  const { target, reward } = data;
  const durationMinutes = Number.isFinite(data.durationDays) && data.durationDays > 0 ? data.durationDays : 5;

  try {
    const { poster, description } = await placeBounty(db, socket, email, {
      target,
      reward,
      durationMs: Math.max(durationMinutes * 60 * 1000, MIN_DURATION_MS),
    });
    const entry = { amount: -reward, description, balanceAfter: Math.round(poster.balance) };
    if (hasAdvancedBookkeeping(poster)) entry.timestamp = Date.now();
    socket.emit('new-transaction', entry);
    socket.emit('update-stats', prepareForClient(poster));
    socket.emit('hit-result', { success: true, message: `Bounty of $${reward.toLocaleString('en-US')} placed on ${target}!` });
    io.emit('hitlist-update');
  } catch (err) {
    if (!(err instanceof BountyError)) console.error('[HITLIST] Placing a bounty failed:', err);
    socket.emit('hit-result', {
      success: false,
      message: err instanceof BountyError ? err.message : 'Something went wrong. Please try again.',
    });
  }
}

// Call before a dead player starts a new life: their old bounties stay up, but
// the new character doesn't get that money back.
async function stopBountyRefunds(db, email) {
  const hits = await db.collection('hitlist')
    .where('posterEmail', '==', email)
    .where('active', '==', true)
    .get();
  await Promise.all(hits.docs.map(doc => doc.ref.update({ posterDied: true })));
}

module.exports = { handlePlaceHit, stopBountyRefunds };
