/**
 * Public façade for the properties feature.
 * Exports the exact same surface that the original properties.js provided
 * so that server.js (and any other consumers) continue to work with only
 * a path change.
 */

const { PROPERTIES, CLAIM_INTERVAL_MS } = require('./constants');
const {
  propertyService,
  rebuildPropertyScheduler,
  startPropertyScheduler,
  stopPropertyScheduler,
  processOverduePropertiesForPlayer,
  restampPlayerEstateRates,
  initPropertyService
} = require('./PropertyService');

async function handleBuyProperty(db, socket, propertyName) {
  return propertyService.buyProperty(db, socket, propertyName);
}

async function handleBuyUpgrade(db, socket, propertyName, upgradeName) {
  return propertyService.buyUpgrade(db, socket, propertyName, upgradeName);
}

async function handleClaimIncome(db, socket) {
  return propertyService.claimIncome(db, socket);
}

module.exports = {
  properties: PROPERTIES,
  claimIntervalMs: CLAIM_INTERVAL_MS,

  handleBuyProperty,
  handleBuyUpgrade,
  handleClaimIncome,

  rebuildPropertyScheduler,
  startPropertyScheduler,
  stopPropertyScheduler,
  processOverduePropertiesForPlayer,
  restampPlayerEstateRates,
  initPropertyService,

  propertyService,
};
