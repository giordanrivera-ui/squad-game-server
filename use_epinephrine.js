const { prepareForClient } = require('./utils');
const { markPlayerAsDead } = require('./combat.js');
const { takeDamage } = require('./guard_decision');
const { DEFAULT_ENHANCED_STAMINA_SECONDS } = require('./hospital_constants');

// ==================== SETTINGS (adjust these) ====================
// Using epinephrine straight from the inventory. The app gets these numbers from
// here (`init`), so this is the only copy. Hospitals have their own durations:
// EPINEPHRINE_DURATION_MINUTES in hospital_constants.js.
const EPINEPHRINE_USE = {
  successChance: { 1: 0.40, 2: 0.50, 3: 0.60, 4: 0.70, 5: 0.75 }, // by quality
  buffMinutes: 5,   // success: Enhanced Stamina
  failDamage: 20,   // failure: health lost (armor doesn't help)
};

const NAME = 'Epinephrine solution';

class UseError extends Error {}

// Uses up one epinephrine of this quality. Returns { success, died, displayName, player }.
async function useEpinephrine(db, email, quality, { random = Math.random } = {}) {
  const chance = Object.hasOwn(EPINEPHRINE_USE.successChance, quality)
    ? EPINEPHRINE_USE.successChance[quality]
    : null;
  if (chance === null) throw new UseError('That epinephrine cannot be used.');

  // Rolled once, so a retried transaction can't change the result.
  const success = random() < chance;
  const docRef = db.collection('players').doc(email);

  return db.runTransaction(async (t) => {
    const doc = await t.get(docRef);
    if (!doc.exists) throw new UseError('Your player profile was not found.');
    const p = doc.data();
    const now = Date.now();

    if (p.dead) throw new UseError('You are dead.');
    if ((p.enhancedStaminaEndTime || 0) > now) throw new UseError('Enhanced Stamina is already active.');

    const inventory = [...(p.inventory || [])];
    const matches = (item) => item?.name === NAME && (item.quality ?? 1) === Number(quality);
    const index = inventory.findIndex(item => matches(item) && !(item.frozenUntil > now));
    if (index === -1) {
      throw new UseError(inventory.some(matches)
        ? 'You cannot use items stolen from a recent crime yet.'
        : 'You no longer have that epinephrine.');
    }
    inventory.splice(index, 1);
    p.inventory = inventory;

    const update = { inventory };
    const displayName = p.displayName;
    let died = false;
    if (success) {
      p.enhancedStaminaEndTime = now + EPINEPHRINE_USE.buffMinutes * 60 * 1000;
      p.enhancedStaminaSeconds = DEFAULT_ENHANCED_STAMINA_SECONDS;
      update.enhancedStaminaEndTime = p.enhancedStaminaEndTime;
      update.enhancedStaminaSeconds = p.enhancedStaminaSeconds;
    } else {
      p.health = p.health ?? 100;
      died = takeDamage(p, EPINEPHRINE_USE.failDamage);
      update.health = p.health;
      if (died) Object.assign(update, { dead: true, displayName: null, displayNameLower: null });
    }
    t.update(docRef, update);
    return { success, died, displayName, player: p };
  });
}

function registerUseEpinephrineHandler(socket, { db, io, removeFromOnlineList }) {
  socket.on('use-epinephrine', async (data) => {
    const email = socket.data.email;
    if (!email) return;
    try {
      const { success, died, displayName, player } = await useEpinephrine(db, email, data?.quality);
      socket.emit('use-epinephrine-result', {
        success,
        died,
        message: success
          ? `It worked! Enhanced Stamina is active for ${EPINEPHRINE_USE.buffMinutes} minutes.`
          : `Bad reaction! You lost ${EPINEPHRINE_USE.failDamage} health.`,
      });
      socket.emit('update-stats', prepareForClient(player));

      if (died) {
        removeFromOnlineList(displayName);
        await markPlayerAsDead(db, player, email, displayName, io);
        socket.emit('player-died');
      }
    } catch (err) {
      if (!(err instanceof UseError)) console.error('[EPINEPHRINE] Use failed:', err);
      socket.emit('use-epinephrine-result', {
        success: false,
        died: false,
        message: err instanceof UseError ? err.message : 'Could not use the epinephrine. Please try again.',
      });
    }
  });
}

module.exports = { registerUseEpinephrineHandler, useEpinephrine, EPINEPHRINE_USE };
