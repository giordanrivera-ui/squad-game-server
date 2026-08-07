'use strict';

const SALARY_INTERVAL_MS = 60 * 60 * 1000; // kept only for reference / future use
const BASE_JOB_COOLDOWN_SEC = 180;         // 3 minutes
const MIN_COOLDOWN_SEC = 30;
const PROCESS_CONCURRENCY = 15;

// Hard safety valve for Firestore transaction write limits (max 500 writes)
const MAX_TRANSACTIONS_PER_BATCH = 400;

// ==================== NEW CONTRACT + SATISFACTION ====================
const CONTRACT_OPTIONS_HOURS = [2, 6, 12, 24, 72, 168]; // 2h, 6h, 12h, 1d, 3d, 7d
const DEFAULT_JOB_SATISFACTION = 150;
const SATISFACTION_DECAY_PER_HOUR = 1;
const SATISFACTION_ZERO_GRACE_MS = 24 * 60 * 60 * 1000; // 24 hours at 0 → leaves

const MAX_FLEET_SIZE = 12;
const MAX_CYCLES_PER_VEHICLE = 110;

module.exports = {
  SALARY_INTERVAL_MS,
  BASE_JOB_COOLDOWN_SEC,
  MIN_COOLDOWN_SEC,
  PROCESS_CONCURRENCY,
  MAX_TRANSACTIONS_PER_BATCH,
  CONTRACT_OPTIONS_HOURS,
  DEFAULT_JOB_SATISFACTION,
  SATISFACTION_DECAY_PER_HOUR,
  SATISFACTION_ZERO_GRACE_MS,
  MAX_FLEET_SIZE,
  MAX_CYCLES_PER_VEHICLE,
};