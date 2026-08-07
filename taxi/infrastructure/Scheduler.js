'use strict';

const { PROCESS_CONCURRENCY } = require('../constants');

/**
 * Simple in-memory event-driven scheduler.
 * Only deals with job/contract events.
 */
class Scheduler {
  constructor() {
    this.jobPending = new Map();    // email → nextTime

    this.jobTimeout = null;
    this.isProcessingJobs = false;

    /** @type {Map<string, import('../domain/TaxiRuntime').TaxiRuntime>} */
    this.runtimes = new Map(); // hot cache only

    this.onJobDue = null;

    // Cleanup for abandoned accounts
    this._cleanupInterval = null;
  }

  registerRuntime(runtime) {
    this.runtimes.set(runtime.email, runtime);
    this._updateJob(runtime.email, runtime.nextJobEventTime);
  }

  unregisterRuntime(email) {
    this.runtimes.delete(email);
    // Pending timestamps stay so offline progress continues
    this._scheduleNextJob();
  }

  // ------------------------------------------------------------------
  // Jobs / Contracts
  // ------------------------------------------------------------------

  _updateJob(email, nextTime) {
    if (typeof nextTime === 'number' && nextTime > 0) {
      this.jobPending.set(email, nextTime);
    } else {
      this.jobPending.delete(email);
    }
    this._scheduleNextJob();
  }

  _scheduleNextJob() {
    if (this.jobTimeout) {
      clearTimeout(this.jobTimeout);
      this.jobTimeout = null;
    }
    if (this.isProcessingJobs) return;

    let earliest = Infinity;
    let earliestEmail = null;
    for (const [email, time] of this.jobPending) {
      if (time < earliest) {
        earliest = time;
        earliestEmail = email;
      }
    }
    if (!earliestEmail) return;

    const delay = Math.max(0, earliest - Date.now());
    this.jobTimeout = setTimeout(() => {
      this._processDueJobs().catch(err => {
        console.error('[TAXI JOB SCHEDULER]', err);
        this.isProcessingJobs = false;
        this._scheduleNextJob();
      });
    }, delay);
  }

  async _processDueJobs() {
    if (this.isProcessingJobs) return;
    this.isProcessingJobs = true;

    try {
      const now = Date.now();
      const due = [];
      for (const [email, time] of this.jobPending) {
        if (time <= now) due.push(email);
      }
      if (!due.length) return;

      for (let i = 0; i < due.length; i += PROCESS_CONCURRENCY) {
        const batch = due.slice(i, i + PROCESS_CONCURRENCY);
        await Promise.all(
          batch.map(email => this.onJobDue && this.onJobDue(email, now))
        );
      }
    } finally {
      this.isProcessingJobs = false;
      this._scheduleNextJob();
    }
  }

  // Public API used by TaxiService after mutations
  notifyJobChanged(email, nextTime) {
    this._updateJob(email, nextTime);
  }

  // ------------------------------------------------------------------
  // Cleanup for abandoned accounts
  // ------------------------------------------------------------------

  startCleanup() {
    if (this._cleanupInterval) return;

    this._cleanupInterval = setInterval(() => {
      this._cleanupStaleEntries();
    }, 6 * 60 * 60 * 1000); // every 6 hours
  }

  stopCleanup() {
    if (this._cleanupInterval) {
      clearInterval(this._cleanupInterval);
      this._cleanupInterval = null;
    }
  }

  _cleanupStaleEntries() {
    const now = Date.now();
    const STALE_THRESHOLD_MS = 7 * 24 * 60 * 60 * 1000; // 7 days past due
    let removed = 0;

    for (const [email, time] of this.jobPending) {
      // Only remove entries that are already far past due
      // and the player is not currently loaded in memory
      if (time < now - STALE_THRESHOLD_MS && !this.runtimes.has(email)) {
        this.jobPending.delete(email);
        removed++;
      }
    }

    if (removed > 0) {
      console.log(`[TAXI SCHEDULER] Cleaned ${removed} stale pending entries`);
    }
  }
}

const scheduler = new Scheduler();
module.exports = { Scheduler, scheduler };