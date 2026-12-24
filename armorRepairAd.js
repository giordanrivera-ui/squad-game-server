const crypto = require('crypto');

// ==================== WATCH AD TO REMOVE THE ARMOR REPAIR COOLDOWN ====================
// Each verified ad removes the whole cooldown, with no limit on ads. Works like
// the sell ban ad (sellBanAd.js):
//   1) the app asks for an ad session ('armor-repair-ad-start'),
//   2) the app shows the ad tagged with that session id,
//   3) Google confirms the ad to GET /admob/ssv, which calls handleVerifiedArmorRepairAd.
// The app never reports the reward itself (except in ALLOW_UNVERIFIED_ADS testing).

const ARMOR_REPAIR_AD_PURPOSE = 'armor-repair';
const SESSION_MS = 15 * 60 * 1000; // how long a handed-out session stays valid

const unverifiedAdsAllowed = () => process.env.ALLOW_UNVERIFIED_ADS === 'true';
const onCooldown = (p, now = Date.now()) => (Number(p?.armorRepairCooldownUntil) || 0) > now;
const sendResult = (socket, success, message) => socket.emit('armor-repair-ad-result', { success, message });

// Step 1 (socket): hand out a one-time ad session if the player is on cooldown.
async function handleArmorRepairAdStart(db, socket) {
  const email = socket.data.email;
  if (!email) return;

  const doc = await db.collection('players').doc(email).get();
  if (!doc.exists) return;
  if (!onCooldown(doc.data())) {
    // Also sends the end of the cooldown again, in case the app had it wrong
    socket.emit('update-stats', { armorRepairCooldownUntil: 0 });
    sendResult(socket, false, 'You can already repair again.');
    return;
  }

  const sessionId = crypto.randomBytes(16).toString('hex');
  const now = Date.now();
  await db.collection('adSessions').doc(sessionId).set({
    email,
    purpose: ARMOR_REPAIR_AD_PURPOSE,
    createdAt: now,
    expiresAt: now + SESSION_MS,
    used: false,
  });
  socket.emit('armor-repair-ad-authorized', { customData: sessionId, allowUnverified: unverifiedAdsAllowed() });
}

// Step 2 (Google → server): called only after verifySsvQuery confirmed Google's
// signature. Applies each session and each Google transaction at most once.
async function handleVerifiedArmorRepairAd(db, params, { findSocketByEmail = () => null } = {}) {
  const sessionId = params.custom_data;
  const transactionId = params.transaction_id;
  if (!sessionId || !transactionId) return { applied: false, reason: 'missing custom_data or transaction_id' };

  const sessionRef = db.collection('adSessions').doc(sessionId);
  const rewardRef = db.collection('adRewards').doc(transactionId);

  // If this throws, the route answers 500 so Google retries.
  const result = await db.runTransaction(async (t) => {
    const sessionDoc = await t.get(sessionRef);
    if (!sessionDoc.exists) return { applied: false, reason: 'unknown ad session' };
    const session = sessionDoc.data();
    if (session.purpose !== ARMOR_REPAIR_AD_PURPOSE) return { applied: false, reason: 'wrong ad session purpose' };
    const { email } = session;

    const rewardDoc = await t.get(rewardRef);
    if (rewardDoc.exists) return { applied: false, reason: 'duplicate reward' };

    const playerRef = db.collection('players').doc(email);
    const playerDoc = await t.get(playerRef);
    if (!playerDoc.exists) return { applied: false, reason: 'player not found' };

    const now = Date.now();
    let reason = null;
    if (session.used) reason = 'ad session already used';
    else if (now > session.expiresAt) reason = 'ad session expired';
    else if (!onCooldown(playerDoc.data(), now)) reason = 'you can already repair again';

    // Record every verified reward so Google's retries can never apply twice.
    t.set(rewardRef, {
      email,
      purpose: ARMOR_REPAIR_AD_PURPOSE,
      sessionId,
      adUnit: params.ad_unit || null,
      applied: !reason,
      reason,
      at: now,
    });
    t.update(sessionRef, { used: true, transactionId });
    if (!reason) t.update(playerRef, { armorRepairCooldownUntil: 0 });
    return { applied: !reason, reason, notify: email };
  });

  const socket = result.notify ? findSocketByEmail(result.notify) : null;
  if (socket && result.applied) {
    socket.emit('update-stats', { armorRepairCooldownUntil: 0 });
    sendResult(socket, true, 'You can repair again.');
  } else if (socket) {
    sendResult(socket, false, `Ad reward not applied (${result.reason}).`);
  }
  console.log(`[ARMOR-AD] Verified ad: ${result.applied ? 'cooldown removed' : `not applied — ${result.reason}`}`);
  return result;
}

// TESTING ONLY: the app reports the ad finished. Refused unless ALLOW_UNVERIFIED_ADS=true.
// Goes through the same checks as a Google-verified reward.
async function handleUnverifiedArmorRepairAd(db, socket, data) {
  const email = socket.data.email;
  if (!email || !unverifiedAdsAllowed()) return; // the real reward comes from Google's callback

  const sessionId = typeof data?.customData === 'string' ? data.customData : '';
  const sessionDoc = /^[0-9a-f]{32}$/.test(sessionId)
    ? await db.collection('adSessions').doc(sessionId).get()
    : null;
  if (!sessionDoc?.exists || sessionDoc.data().email !== email) {
    sendResult(socket, false, 'Invalid ad session.');
    return;
  }

  console.warn(`[ARMOR-AD] ⚠️ Accepting UNVERIFIED ad report from ${email} (testing only)`);
  await handleVerifiedArmorRepairAd(db, {
    custom_data: sessionId,
    transaction_id: `unverified-${sessionId}`,
  }, { findSocketByEmail: () => socket });
}

module.exports = {
  ARMOR_REPAIR_AD_PURPOSE, handleArmorRepairAdStart, handleVerifiedArmorRepairAd, handleUnverifiedArmorRepairAd,
};
