const crypto = require('crypto');

// ==================== WATCH AD TO SHORTEN A SELL BAN ====================
// A player banned from selling (failed 80% / 100% sale) can watch rewarded ads
// to shorten the ban. Each verified ad takes SELL_BAN_AD_REDUCTION_MS off, with
// no limit on how many ads per ban. Works like the special op cooldown ad:
//   1) the app asks for an ad session ('sell-ban-ad-start'),
//   2) the app shows the ad tagged with that session id,
//   3) Google confirms the ad to GET /admob/ssv, which calls handleVerifiedSellBanAd.
// The app never reports the reward itself (except in ALLOW_UNVERIFIED_ADS testing).

const SELL_BAN_AD_PURPOSE = 'sell-ban';
const SELL_BAN_AD_REDUCTION_MS = 2 * 60 * 60 * 1000; // 2 hours per ad
const SELL_BAN_AD_SESSION_MS = 15 * 60 * 1000;      // how long a handed-out session stays valid

function unverifiedAdsAllowed() {
  return process.env.ALLOW_UNVERIFIED_ADS === 'true';
}

function getSellBanRemaining(playerData, now = Date.now()) {
  return Math.max(0, (Number(playerData?.sellBanEndTime) || 0) - now);
}

// New ban end after one ad: 2 hours earlier, or 0 (ban over) if 2 hours or less was left.
function reduceSellBanWithAd(sellBanEndTime, now = Date.now()) {
  const remaining = Math.max(0, (Number(sellBanEndTime) || 0) - now);
  if (remaining <= SELL_BAN_AD_REDUCTION_MS) return 0;
  return Number(sellBanEndTime) - SELL_BAN_AD_REDUCTION_MS;
}

function formatRemaining(ms) {
  const totalMinutes = Math.ceil(ms / 60000);
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

// Step 1 (socket): hand out a one-time ad session if the player is banned.
async function handleSellBanAdStart(db, socket) {
  const email = socket.data.email;
  if (!email) return;

  const doc = await db.collection('players').doc(email).get();
  if (!doc.exists) return;

  if (getSellBanRemaining(doc.data()) <= 0) {
    socket.emit('sell-ban-ad-result', { success: false, message: 'You already have customers. You can sell now.' });
    return;
  }

  const sessionId = crypto.randomBytes(16).toString('hex');
  const now = Date.now();
  await db.collection('adSessions').doc(sessionId).set({
    email,
    purpose: SELL_BAN_AD_PURPOSE,
    createdAt: now,
    expiresAt: now + SELL_BAN_AD_SESSION_MS,
    used: false,
  });

  socket.emit('sell-ban-ad-authorized', { customData: sessionId, allowUnverified: unverifiedAdsAllowed() });
}

// Step 2 (Google → server): called only after verifySsvQuery confirmed Google's
// signature. Applies each session and each Google transaction at most once.
// Returns { applied, reason, until }.
async function handleVerifiedSellBanAd(db, params, { findSocketByEmail = () => null } = {}) {
  const sessionId = params.custom_data;
  const transactionId = params.transaction_id;
  if (!sessionId || !transactionId) return { applied: false, reason: 'missing custom_data or transaction_id' };

  const sessionRef = db.collection('adSessions').doc(sessionId);
  const rewardRef = db.collection('adRewards').doc(transactionId);

  let email = null;
  let result;
  try {
    result = await db.runTransaction(async (transaction) => {
      // ---------- Reads ----------
      const sessionDoc = await transaction.get(sessionRef);
      if (!sessionDoc.exists) return { applied: false, reason: 'unknown ad session' };
      const session = sessionDoc.data();
      if (session.purpose !== SELL_BAN_AD_PURPOSE) return { applied: false, reason: 'wrong ad session purpose' };
      email = session.email;

      const rewardDoc = await transaction.get(rewardRef);
      if (rewardDoc.exists) return { applied: false, reason: 'duplicate reward', silent: true };

      const playerRef = db.collection('players').doc(email);
      const playerDoc = await transaction.get(playerRef);
      if (!playerDoc.exists) return { applied: false, reason: 'player not found' };
      const p = playerDoc.data();

      // ---------- Checks ----------
      const now = Date.now();
      let reason = null;
      if (session.used) reason = 'ad session already used';
      else if (now > session.expiresAt) reason = 'ad session expired';
      else if (getSellBanRemaining(p, now) <= 0) reason = 'you already have customers';

      // ---------- Writes ----------
      // Record every verified reward so Google's retries can never apply twice.
      transaction.set(rewardRef, {
        email,
        purpose: SELL_BAN_AD_PURPOSE,
        sessionId,
        adUnit: params.ad_unit || null,
        applied: !reason,
        reason,
        at: now,
      });
      transaction.update(sessionRef, { used: true, transactionId });
      if (reason) return { applied: false, reason };

      const until = reduceSellBanWithAd(p.sellBanEndTime, now);
      transaction.update(playerRef, { sellBanEndTime: until });
      return { applied: true, until };
    });
  } catch (err) {
    console.error('[SELL-BAN-AD] Ad reward failed:', err);
    throw err; // the route answers 500 so Google retries
  }

  const socket = email ? findSocketByEmail(email) : null;
  if (socket && !result.silent) {
    if (result.applied) {
      socket.emit('update-stats', { sellBanEndTime: result.until });
      socket.emit('sell-ban-ad-result', {
        success: true,
        sellBanEndTime: result.until,
        message: result.until === 0
          ? 'Ad verified — you found new customers! You can sell again.'
          : `Ad verified — ${formatRemaining(result.until - Date.now())} left until you find new customers.`,
      });
    } else {
      socket.emit('sell-ban-ad-result', { success: false, message: `Ad reward not applied (${result.reason}).` });
    }
  }

  console.log(`[SELL-BAN-AD] Verified ad for ${email || 'unknown'}: ${result.applied
    ? `ban ${result.until === 0 ? 'cleared' : `now ends ${new Date(result.until).toISOString()}`}`
    : `not applied — ${result.reason}`}`);
  return result;
}

// TESTING ONLY: the app reports the ad finished. Refused unless ALLOW_UNVERIFIED_ADS=true.
// Goes through the same checks as a Google-verified reward.
async function handleUnverifiedSellBanAd(db, socket, data) {
  const email = socket.data.email;
  if (!email) return;

  if (!unverifiedAdsAllowed()) {
    console.warn(`[SELL-BAN-AD] Refused unverified ad report from ${email} (ALLOW_UNVERIFIED_ADS is off)`);
    return; // stay silent: the real reward comes from Google's callback
  }

  const sessionId = typeof data?.customData === 'string' ? data.customData : '';
  if (!/^[0-9a-f]{32}$/.test(sessionId)) {
    socket.emit('sell-ban-ad-result', { success: false, message: 'Invalid ad session.' });
    return;
  }

  const sessionDoc = await db.collection('adSessions').doc(sessionId).get();
  if (!sessionDoc.exists || sessionDoc.data().email !== email) {
    socket.emit('sell-ban-ad-result', { success: false, message: 'Invalid ad session.' });
    return;
  }

  console.warn(`[SELL-BAN-AD] ⚠️ Accepting UNVERIFIED ad report from ${email} (ALLOW_UNVERIFIED_ADS=true — testing only)`);
  await handleVerifiedSellBanAd(db, {
    custom_data: sessionId,
    transaction_id: `unverified-${sessionId}`,
    ad_unit: null,
  }, { findSocketByEmail: () => socket });
}

module.exports = {
  SELL_BAN_AD_PURPOSE,
  SELL_BAN_AD_REDUCTION_MS,
  reduceSellBanWithAd,
  handleSellBanAdStart,
  handleVerifiedSellBanAd,
  handleUnverifiedSellBanAd,
};
