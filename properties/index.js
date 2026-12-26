/**
 * Updated façade – adds tax exports while keeping the original surface.
 * Drop-in replacement for the existing properties/index.js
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

const {
  applyTaxRebuild,
  incomeCapTime,
  buildPaymentUpdates,
  bornFrozenLastClaim
} = require('./propertyTaxIntegration');
const {
  startPropertyTaxReminders,
  getTaxRemindersForClient,
  handleSetTaxReminder
} = require('./propertyTaxReminder');

async function handleBuyProperty(db, socket, propertyName) {
  return propertyService.buyProperty(db, socket, propertyName);
}

async function handleBuyUpgrade(db, socket, propertyName, upgradeName) {
  return propertyService.buyUpgrade(db, socket, propertyName, upgradeName);
}

async function handleClaimIncome(db, socket) {
  return propertyService.claimIncome(db, socket);
}

async function handlePayPropertyTax(db, socket) {
  return propertyService.payPropertyTax(db, socket);
}

module.exports = {
  properties: PROPERTIES,
  claimIntervalMs: CLAIM_INTERVAL_MS,

  handleBuyProperty,
  handleBuyUpgrade,
  handleClaimIncome,
  handlePayPropertyTax,
  handleSetTaxReminder,

  rebuildPropertyScheduler,
  startPropertyScheduler,
  stopPropertyScheduler,
  startPropertyTaxReminders,
  getTaxRemindersForClient,
  processOverduePropertiesForPlayer,
  restampPlayerEstateRates,
  initPropertyService,

  applyTaxRebuild,
  incomeCapTime,
  buildPaymentUpdates,
  bornFrozenLastClaim,

  propertyService,
};
