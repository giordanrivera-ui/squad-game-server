// use_bpc157.js
const { prepareForClient } = require('./utils');
const { useConsumable, registerUseHandler } = require('./use_consumable');

// ==================== SETTINGS (adjust these) ====================
// The app gets these numbers from here (`init`), so this is the only copy.
const BPC157_USE = {
  successChance: { 1: 0.40, 2: 0.50, 3: 0.60, 4: 0.70, 5: 0.80 }, // by quality
  maxHealthBoost: 10, // success: extra max health (current health rises with it)
  boostMinutes: 15,
  failDamage: 22,     // failure: health lost (armor doesn't help)
};

// While boosted, the player's maxHealth already includes the boost, and two extra
// fields say how much of it is temporary and until when:
//   maxHealthBoost, maxHealthBoostEndTime (both 0 when there is no boost)

const BOOST_FIELDS = ['health', 'maxHealth', 'maxHealthBoost', 'maxHealthBoostEndTime'];
const RETRY_MS = 30 * 1000;
const boostFields = (p) => Object.fromEntries(BOOST_FIELDS.map(f => [f, p[f]]));

function removeBoost(p) {
  p.maxHealth = (p.maxHealth || 100) - (p.maxHealthBoost || 0);
  p.health = Math.min(p.health ?? 100, p.maxHealth);
  p.maxHealthBoost = 0;
  p.maxHealthBoostEndTime = 0;
}

const BPC157 = {
  name: 'BPC-157',
  label: 'BPC-157',
  event: 'use-bpc157',
  countField: 'bpc157Uses',
  settings: BPC157_USE,
  successMessage: `It worked! +${BPC157_USE.maxHealthBoost} max health for ${BPC157_USE.boostMinutes} minutes.`,
  checkActive: (p, now) => ((p.maxHealthBoostEndTime || 0) > now ? 'BPC-157 is already active.' : null),
  applySuccess(p, now) {
    removeBoost(p); // one that ran out a moment ago
    p.maxHealthBoost = BPC157_USE.maxHealthBoost;
    p.maxHealthBoostEndTime = now + BPC157_USE.boostMinutes * 60 * 1000;
    p.maxHealth += p.maxHealthBoost;
    p.health += p.maxHealthBoost;
    return boostFields(p);
  },
};

const useBpc157 = (db, email, quality, options) => useConsumable(db, email, quality, BPC157, options);

// ==================== END OF THE BOOST ====================
const timers = new Map(); // email -> timeout

function scheduleBoostEnd(db, io, email, endTime) {
  clearTimeout(timers.get(email));
  timers.set(email, setTimeout(async () => {
    timers.delete(email);
    try {
      await endBoost(db, io, email);
    } catch (err) {
      console.error('[BPC-157] Ending a boost failed, retrying soon:', err);
      scheduleBoostEnd(db, io, email, Date.now() + RETRY_MS);
    }
  }, Math.max(0, endTime - Date.now())));
}

// Takes the extra max health away if its time is up.
async function endBoost(db, io, email) {
  const docRef = db.collection('players').doc(email);
  const { player, endTime } = await db.runTransaction(async (t) => {
    const p = (await t.get(docRef)).data();
    if (!p?.maxHealthBoostEndTime) return {};
    if (p.maxHealthBoostEndTime > Date.now()) return { endTime: p.maxHealthBoostEndTime };
    removeBoost(p);
    t.update(docRef, boostFields(p));
    return { player: p };
  });
  if (endTime) return scheduleBoostEnd(db, io, email, endTime);
  if (!player) return;
  // Look once more: another action that was saving the whole player at this moment
  // could have put the boost back.
  scheduleBoostEnd(db, io, email, Date.now() + RETRY_MS);
  for (const s of io.sockets.sockets.values()) {
    if (s.data?.email === email) s.emit('update-stats', prepareForClient(player));
  }
}

// Call once when the server starts: boosts still running, or that ran out meanwhile.
async function startBpc157Boosts(db, io) {
  const boosted = await db.collection('players').where('maxHealthBoostEndTime', '>', 0).get();
  for (const doc of boosted.docs) scheduleBoostEnd(db, io, doc.id, doc.data().maxHealthBoostEndTime);
}

function registerUseBpc157Handler(socket, deps) {
  registerUseHandler(socket, {
    ...BPC157,
    onUsed: ({ email, success, player }) => {
      if (success) scheduleBoostEnd(deps.db, deps.io, email, player.maxHealthBoostEndTime);
    },
  }, deps);
}

module.exports = { registerUseBpc157Handler, startBpc157Boosts, endBoost, useBpc157, BPC157_USE };
