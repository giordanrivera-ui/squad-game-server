'use strict';

const {
  BASE_JOB_COOLDOWN_SEC,
  MIN_COOLDOWN_SEC,
  MAX_TRANSACTIONS_PER_BATCH,
  CONTRACT_OPTIONS_HOURS,
} = require('../constants');

/**
 * Whether this driver is on a contract with this vehicle. Several drivers can have
 * the same name, so the id decides. Only very old data has no id.
 */
function isDriverOf(driver, vehicle) {
  if (vehicle.assignedDriverId) return vehicle.assignedDriverId === driver.driverId;
  return Boolean(vehicle.assignedDriverName) && vehicle.assignedDriverName === driver.name;
}

function getBaseCooldown(skill = 1) {
  return Math.max(MIN_COOLDOWN_SEC, BASE_JOB_COOLDOWN_SEC - skill);
}

function generateJobDurationSeconds() {
  // 300, 310, ..., 630
  return 300 + Math.floor(Math.random() * 34) * 10;
}

function calculatePayout(seconds, skill = 1) {
  return Math.round((seconds / 3) * ((skill / 100) + 1));
}

function calculateExpGained(seconds) {
  return Math.floor(seconds / 10);
}

function getContractCost(salary, hours) {
  return Math.round(Number(salary) || 0) * hours;
}

/**
 * Ensures we never exceed Firestore's 500-write transaction limit.
 * Keeps the most recent events detailed; summarises the older excess
 * into a single entry that preserves the exact net delta.
 */
function prepareMoneyEvents(events) {
  if (!Array.isArray(events) || events.length === 0) return [];

  if (events.length <= MAX_TRANSACTIONS_PER_BATCH) {
    return events;
  }

  const keepCount = MAX_TRANSACTIONS_PER_BATCH - 1;
  const detailed = events.slice(-keepCount);
  const excess = events.slice(0, events.length - keepCount);

  const excessDelta = excess.reduce((sum, e) => sum + e.amount, 0);

  const hasPositive = excess.some(e => e.amount > 0);
  const hasNegative = excess.some(e => e.amount < 0);

  let description;
  if (hasPositive && hasNegative) {
    description = `Taxi activity (summarised ${excess.length} events while offline)`;
  } else if (excessDelta >= 0) {
    description = `Taxi Income (summarised ${excess.length} jobs while offline)`;
  } else {
    description = `Driver contracts (summarised ${excess.length} payments while offline)`;
  }

  const summary = {
    amount: excessDelta,
    description,
  };

  return [summary, ...detailed];
}

module.exports = {
  isDriverOf,
  getBaseCooldown,
  generateJobDurationSeconds,
  calculatePayout,
  calculateExpGained,
  getContractCost,
  prepareMoneyEvents,
  CONTRACT_OPTIONS_HOURS,
};