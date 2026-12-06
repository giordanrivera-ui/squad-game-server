/**
 * PropertyTax integration helpers (unchanged logic, included for completeness).
 * bornFrozenLastClaim is now used by buyProperty.
 */

const { rebuildTax } = require('./PropertyTaxCalculator');
const { CLAIM_INTERVAL_MS } = require('./constants');
const { estateIncome } = require('./PropertyCalculator');

function bornFrozenLastClaim(player, now = Date.now()) {
  const freezeAt = player.propertyTaxFreezeAt;
  if (freezeAt && now >= freezeAt) {
    return freezeAt;
  }
  return null;
}

function applyTaxRebuild(player, now = Date.now()) {
  const result = rebuildTax(player, now, {
    estateIncome,
    intervalMs: CLAIM_INTERVAL_MS
  });

  player.propertyTaxUnpaidBill = result.unpaidBill;
  player.propertyTaxFreezeAt = result.freezeAt;
  player.propertyTaxLastProcessedWeek = result.lastProcessedWeek;
  player.propertyTaxTrailingAlreadyAdded = result.trailingAlreadyAdded;
  if (result.graceIncomeSnapshot != null) {
    player.propertyTaxGraceIncomeSnapshot = result.graceIncomeSnapshot;
  }

  if (result.frozenClaims) {
    player.propertyClaims = result.frozenClaims;
  }

  const updates = {
    propertyTaxUnpaidBill: result.unpaidBill,
    propertyTaxFreezeAt: result.freezeAt,
    propertyTaxLastProcessedWeek: result.lastProcessedWeek,
    propertyTaxTrailingAlreadyAdded: result.trailingAlreadyAdded
  };
  if (result.graceIncomeSnapshot != null) {
    updates.propertyTaxGraceIncomeSnapshot = result.graceIncomeSnapshot;
  }
  if (result.frozenClaims) {
    updates.propertyClaims = result.frozenClaims;
  }

  return {
    ...updates,
    shouldHideSection: result.shouldHideSection
  };
}

function incomeCapTime(player, now = Date.now()) {
  const freezeAt = player.propertyTaxFreezeAt;
  if (freezeAt && now >= freezeAt) return freezeAt;
  return now;
}

function buildPaymentUpdates(player, availableBalance) {
  const bill = player.propertyTaxUnpaidBill || 0;
  if (bill <= 0) return { error: 'no_bill' };
  if (availableBalance < bill) return { error: 'insufficient_funds' };

  return {
    balanceDelta: -bill,
    propertyTaxUnpaidBill: 0,
    propertyTaxFreezeAt: null,
    propertyTaxTrailingAlreadyAdded: false,
    propertyTaxGraceIncomeSnapshot: null
  };
}

module.exports = {
  applyTaxRebuild,
  incomeCapTime,
  buildPaymentUpdates,
  bornFrozenLastClaim,
};
