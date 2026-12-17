/**
 * MaintenanceService – fee formula, cheapest-first payment, auto-disable,
 * transaction logging, and offline catch-up.
 *
 * nextMaintenanceTime is the single source of truth for when a hospital is due.
 * The periodic checker and the catch-up path both honour it.
 */

const admin = require('firebase-admin');
const { getAvailableBalance, prepareForClient, hasAdvancedBookkeeping } = require('../../utils');
const { MAINTENANCE_CHECK_INTERVAL_MS } = require('../../hospital_constants');
const { hospitalRepository } = require('./HospitalRepository');
const { timerService } = require('./TimerService');

class MaintenanceService {
  constructor() {
    this.intervalId = null;
    this.db = null;
    this.onlineSockets = null;
    this.io = null;
    this.processingOwners = new Set(); // single-flight lock per owner
  }

  start(db, { onlineSockets, io }) {
    this.db = db;
    this.onlineSockets = onlineSockets;
    this.io = io;

    if (this.intervalId) clearInterval(this.intervalId);

    this.intervalId = setInterval(() => {
      this._runCheck().catch(err => {
        console.error('[HOSPITAL MAINT] Critical error in maintenance checker:', err);
      });
    }, MAINTENANCE_CHECK_INTERVAL_MS);

    console.log('[HOSPITAL MAINT] Maintenance checker started (every 20 minutes)');
  }

  /**
   * Schedule a precise one-shot timer for a single hospital.
   * Safe to call repeatedly — TimerService cancels any previous timer for the same key.
   */
  scheduleMaintenance(hospitalId, nextTime) {
    if (!hospitalId || !nextTime || nextTime <= Date.now()) return;
    const key = `maint:${hospitalId}`;
    timerService.schedule(key, nextTime, async () => {
      const hospital = hospitalRepository.get(hospitalId);
      const ownerEmail = hospital?.ownerEmail || null;
      if (ownerEmail) {
        await this.catchUpForOwner(ownerEmail);
      }
    });
  }

  cancelMaintenance(hospitalId) {
    if (!hospitalId) return;
    timerService.cancel(`maint:${hospitalId}`);
  }

  /**
   * After startup catch-up has run, schedule precise timers for every
   * hospital that still has a future nextMaintenanceTime.
   */
  scheduleAllFuture() {
    const now = Date.now();
    for (const [id, hospital] of hospitalRepository.cache) {
      if (hospital.offerInjuryHealing === true && hospital.nextMaintenanceTime > now) {
        this.scheduleMaintenance(id, hospital.nextMaintenanceTime);
      }
    }
  }

  stop() {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
  }

  /**
   * Process overdue maintenance.
   * @param {string|null} ownerEmail – if provided, only that owner is processed.
   *                                   if null, every owner with overdue hospitals is processed.
   * Safe to call on server start and on player reconnect.
   */
  async catchUpForOwner(ownerEmail = null) {
    const now = Date.now();
    const offering = [];

    for (const [id, hospital] of hospitalRepository.cache) {
      if (hospital.offerInjuryHealing !== true || !hospital.ownerEmail) continue;
      if (ownerEmail && hospital.ownerEmail !== ownerEmail) continue;

      const next = hospital.nextMaintenanceTime;
      // Due if missing or already in the past
      if (!next || next <= now) {
        offering.push({ id, hospital });
      }
    }

    if (offering.length === 0) return;

    await this._processOffering(offering);
  }

  async _runCheck() {
    // Periodic tick: treat any hospital whose nextMaintenanceTime is due (or missing)
    // as eligible. This makes the interval itself catch-up safe.
    const now = Date.now();
    const offering = [];

    for (const [id, hospital] of hospitalRepository.cache) {
      if (hospital.offerInjuryHealing !== true || !hospital.ownerEmail) continue;

      const next = hospital.nextMaintenanceTime;
      if (!next || next <= now) {
        offering.push({ id, hospital });
      }
    }

    if (offering.length === 0) return;

    await this._processOffering(offering);
  }

  /**
   * Shared payment logic used by both the periodic checker and catch-up.
   * Groups by owner, pays cheapest-first, writes transaction docs,
   * advances nextMaintenanceTime, emits live updates when the owner is online,
   * and auto-disables hospitals that cannot be paid.
   */
  async _processOffering(offering) {
    const hospitalsByOwner = {};
    for (const item of offering) {
      const email = item.hospital.ownerEmail;
      if (!hospitalsByOwner[email]) hospitalsByOwner[email] = [];
      hospitalsByOwner[email].push(item);
    }

    const hospitalsToDisable = [];

    for (const [ownerEmail, ownerHospitals] of Object.entries(hospitalsByOwner)) {
      // Single-flight: skip if another catch-up is already processing this owner
      if (this.processingOwners.has(ownerEmail)) {
        console.log(`[HOSPITAL MAINT] Skipping concurrent catch-up for ${ownerEmail}`);
        continue;
      }
      this.processingOwners.add(ownerEmail);

      const ownerRef = this.db.collection('players').doc(ownerEmail);

      try {
        // Re-validate under the lock – drop hospitals whose timer was already advanced
        const now = Date.now();
        const stillDue = ownerHospitals.filter(({ hospital }) => {
          const next = hospital.nextMaintenanceTime;
          return !next || next <= now;
        });
        if (stillDue.length === 0) continue;
        const txResult = await this.db.runTransaction(async (transaction) => {
          const ownerSnap = await transaction.get(ownerRef);
          if (!ownerSnap.exists) {
            return { success: false };
          }

          const owner = ownerSnap.data();
          let availableBalance = getAvailableBalance(owner);
          let runningBalance = owner.balance || 0;

          const paidHospitals = [];
          const toDisableThisOwner = [];
          const hospitalsPaid = [];

          const hospitalsWithFees = stillDue
            .map(({ id, hospital }) => ({
              id,
              hospital,
              fee: hospital.calculateMaintenanceFee()
            }))
            .sort((a, b) => a.fee - b.fee);

          let totalDeducted = 0;

          for (const item of hospitalsWithFees) {
            const fee = item.fee;
            if (fee <= 0) continue;

            if (availableBalance >= fee) {
              availableBalance -= fee;
              runningBalance -= fee;
              totalDeducted += fee;

              const txRef = ownerRef.collection('transactions').doc();
              transaction.set(txRef, {
                amount: -fee,
                description: `Hospital Maintenance - Injury Healing ($${fee})`,
                balanceAfter: runningBalance,
                timestamp: admin.firestore.FieldValue.serverTimestamp()
              });

              paidHospitals.push({ fee, balanceAfter: runningBalance });
              hospitalsPaid.push(item.id);
            } else {
              toDisableThisOwner.push({
                id: item.id,
                ownerEmail,
                displayName: owner.displayName || ownerEmail
              });
            }
          }

          if (totalDeducted > 0) {
            transaction.update(ownerRef, {
              balance: admin.firestore.FieldValue.increment(-totalDeducted)
            });
          }

          return {
            success: true,
            displayName: owner.displayName || ownerEmail,
            paidHospitals,
            totalDeducted,
            hospitalsToDisable: toDisableThisOwner,
            hospitalsPaid
          };
        });

        if (txResult.success) {
          if (txResult.totalDeducted > 0) {
            console.log(
              `[HOSPITAL MAINT] $${txResult.totalDeducted} deducted from ${txResult.displayName} ` +
              `(${txResult.paidHospitals.length} hospital${txResult.paidHospitals.length === 1 ? '' : 's'})`
            );
          }

          hospitalsToDisable.push(...txResult.hospitalsToDisable);

          // Advance nextMaintenanceTime for every hospital that was paid
          if (txResult.hospitalsPaid && txResult.hospitalsPaid.length > 0) {
            const nextTime = Date.now() + MAINTENANCE_CHECK_INTERVAL_MS;
            for (const hospitalId of txResult.hospitalsPaid) {
              await hospitalRepository.update(hospitalId, (h) => {
                h.nextMaintenanceTime = nextTime;
              });
              // Schedule the next precise timer
              this.scheduleMaintenance(hospitalId, nextTime);
            }
          }

          // Notify owner if online
          const socket = this.onlineSockets.get(txResult.displayName);
          if (socket && txResult.totalDeducted > 0) {
            const freshDoc = await this.db.collection('players').doc(ownerEmail).get();
            if (freshDoc.exists) {
              const freshData = freshDoc.data();
              socket.emit('update-stats', prepareForClient(freshData));

              const includeTs = hasAdvancedBookkeeping(freshData);
              for (const paid of txResult.paidHospitals) {
                const payload = {
                  amount: -paid.fee,
                  description: `Hospital Maintenance - Injury Healing ($${paid.fee})`,
                  balanceAfter: paid.balanceAfter
                };
                if (includeTs) payload.timestamp = Date.now();
                socket.emit('new-transaction', payload);
              }
            }
          }
        }
      } catch (err) {
        console.error(`[HOSPITAL MAINT] Transaction failed for owner ${ownerEmail}:`, err);
      } finally {
        this.processingOwners.delete(ownerEmail);
      }
    }

    // Disable hospitals that could not be paid for
    if (hospitalsToDisable.length > 0) {
      for (const item of hospitalsToDisable) {
        await hospitalRepository.update(item.id, (h) => {
          h.offerInjuryHealing = false;
          h.nextMaintenanceTime = null;
        });
        this.cancelMaintenance(item.id);
      }

      console.log(
        `[HOSPITAL MAINT] Auto-disabled Injury Healing on ${hospitalsToDisable.length} hospital(s).`
      );

      const notifiedOwners = new Set();
      for (const item of hospitalsToDisable) {
        if (notifiedOwners.has(item.ownerEmail)) continue;
        notifiedOwners.add(item.ownerEmail);

        const socket = this.onlineSockets.get(item.displayName);
        if (socket) {
          socket.emit('error', {
            message:
              "Injury Healing has been automatically disabled on one or more of your hospitals because you don't have enough money for the maintenance fee(s)."
          });
        }
      }
    }
  }
}

const maintenanceService = new MaintenanceService();

module.exports = {
  MaintenanceService,
  maintenanceService
};
