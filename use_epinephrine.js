const { useConsumable, registerUseHandler } = require('./use_consumable');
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

const EPINEPHRINE = {
  name: 'Epinephrine solution',
  label: 'epinephrine',
  event: 'use-epinephrine',
  countField: 'epinephrineUses',
  settings: EPINEPHRINE_USE,
  successMessage: `It worked! Enhanced Stamina is active for ${EPINEPHRINE_USE.buffMinutes} minutes.`,
  checkActive: (p, now) => ((p.enhancedStaminaEndTime || 0) > now ? 'Enhanced Stamina is already active.' : null),
  applySuccess(p, now) {
    p.enhancedStaminaEndTime = now + EPINEPHRINE_USE.buffMinutes * 60 * 1000;
    p.enhancedStaminaSeconds = DEFAULT_ENHANCED_STAMINA_SECONDS;
    return { enhancedStaminaEndTime: p.enhancedStaminaEndTime, enhancedStaminaSeconds: p.enhancedStaminaSeconds };
  },
};

const useEpinephrine = (db, email, quality, options) => useConsumable(db, email, quality, EPINEPHRINE, options);
const registerUseEpinephrineHandler = (socket, deps) => registerUseHandler(socket, EPINEPHRINE, deps);

module.exports = { registerUseEpinephrineHandler, useEpinephrine, EPINEPHRINE_USE };
