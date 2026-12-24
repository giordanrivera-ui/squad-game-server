'use strict';

/**
 * Taxi Tycoon + shared constants
 */

// ------------------------------------------------------------------
// Taxi – Job & Cooldown
// ------------------------------------------------------------------
const BASE_JOB_COOLDOWN_SEC = 180;          // base seconds between jobs
const MIN_COOLDOWN_SEC = 30;                // floor after skill reduction
const MAX_TRANSACTIONS_PER_BATCH = 40;      // safety limit inside one Firestore transaction

// ------------------------------------------------------------------
// Taxi – Fleet & Contracts
// ------------------------------------------------------------------
const MAX_FLEET_SIZE = 10;
// Most drivers a player can have scouted and waiting, so also the most per request.
// The app has the same number (maxScoutedDrivers in hr_screen.dart).
const MAX_SCOUTED_DRIVERS = 50;
const MAX_CYCLES_PER_VEHICLE = 110;         // max jobs one vehicle can advance in a single catch-up
const CONTRACT_OPTIONS_HOURS = [1, 2, 4, 8, 12, 24];

// ------------------------------------------------------------------
// Taxi – Driver Satisfaction
// ------------------------------------------------------------------
const DEFAULT_JOB_SATISFACTION = 150;
const SATISFACTION_DECAY_PER_HOUR = 1;       // currently 1 point per hour
const SATISFACTION_ZERO_GRACE_MS = 24 * 60 * 60 * 1000; // 24 hours after reaching 0

// ------------------------------------------------------------------
// Taxi – Offline / Flush (Option 2) – FIXED
// ------------------------------------------------------------------
const TAXI_OFFLINE_FLUSH_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes (was 30)
const TAXI_OFFLINE_FLUSH_BATCH_SIZE = 50;             // was 20

// ------------------------------------------------------------------
// Scheduler
// ------------------------------------------------------------------
const PROCESS_CONCURRENCY = 15;

// ------------------------------------------------------------------
// Exports
// ------------------------------------------------------------------
module.exports = {
  // Job / cooldown
  BASE_JOB_COOLDOWN_SEC,
  MIN_COOLDOWN_SEC,
  MAX_TRANSACTIONS_PER_BATCH,

  // Fleet & contracts
  MAX_FLEET_SIZE,
  MAX_SCOUTED_DRIVERS,
  MAX_CYCLES_PER_VEHICLE,
  CONTRACT_OPTIONS_HOURS,

  // Satisfaction
  DEFAULT_JOB_SATISFACTION,
  SATISFACTION_DECAY_PER_HOUR,
  SATISFACTION_ZERO_GRACE_MS,

  // Offline flush
  TAXI_OFFLINE_FLUSH_INTERVAL_MS,
  TAXI_OFFLINE_FLUSH_BATCH_SIZE,

  // Scheduler
  PROCESS_CONCURRENCY,
};