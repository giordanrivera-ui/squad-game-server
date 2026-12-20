'use strict';

const admin = require('firebase-admin');
const { prepareMoneyEvents } = require('../domain/formulas');
const { hasAdvancedBookkeeping } = require('../../utils');
const { redisClient } = require('../../redis'); // ← adjust path if needed

/**
 * All Firestore + Redis I/O for the taxi system lives here.
 */
class TaxiRepository {
  constructor(db) {
    this.db = db;
  }

  // ------------------------------------------------------------------
  // REDIS HELPERS
  // ------------------------------------------------------------------

  async saveToRedis(email, runtime) {
    try {
      const key = `taxi:state:${email}`;
      const data = runtime.toFirestore();
      await redisClient.set(key, JSON.stringify(data));
    } catch (err) {
      console.error(`[TAXI REDIS SAVE] ${email}:`, err.message);
    }
  }

  async loadFromRedis(email) {
    try {
      const key = `taxi:state:${email}`;
      const raw = await redisClient.get(key);
      if (!raw) return null;
      return JSON.parse(raw);
    } catch (err) {
      console.error(`[TAXI REDIS LOAD] ${email}:`, err.message);
      return null;
    }
  }

  // ------------------------------------------------------------------
  // FIRESTORE METHODS
  // ------------------------------------------------------------------

  /** Deletes a player's whole taxi business (Redis cache + Firestore). Used on death. */
  async deleteTaxiState(email) {
    try {
      await redisClient.del(`taxi:state:${email}`);
    } catch (err) {
      console.error(`[TAXI REDIS DELETE] ${email}:`, err.message);
    }
    await this.db.collection('taxiStates').doc(email).delete();
  }

  async loadTaxiState(email) {
    // 1. Try Redis first (fast)
    const fromRedis = await this.loadFromRedis(email);
    if (fromRedis) return fromRedis;

    // 2. Fallback to Firestore
    const snap = await this.db.collection('taxiStates').doc(email).get();
    if (!snap.exists) return null;

    const data = snap.data();

    // Cache in Redis for next time
    try {
      await redisClient.set(`taxi:state:${email}`, JSON.stringify(data));
    } catch (e) {}

    return data;
  }

  async ensureTaxiState(email, initial = {}) {
    // Try Redis first
    const fromRedis = await this.loadFromRedis(email);
    if (fromRedis) return fromRedis;

    const ref = this.db.collection('taxiStates').doc(email);
    const snap = await ref.get();

    if (snap.exists) {
      const data = snap.data();
      try {
        await redisClient.set(`taxi:state:${email}`, JSON.stringify(data));
      } catch (e) {}
      return data;
    }

    const data = {
      fleet: [],
      hiredDrivers: [],
      scoutedDrivers: [],
      nextJobEventTime: null,
      updatedAt: Date.now(),
      ...initial,
    };

    await ref.set(data);

    try {
      await redisClient.set(`taxi:state:${email}`, JSON.stringify(data));
    } catch (e) {}

    return data;
  }

  async getAllPendingTimestamps() {
    const snap = await this.db
      .collection('taxiStates')
      .where('nextJobEventTime', '!=', null)
      .get();

    const result = [];
    const now = Date.now();

    for (const doc of snap.docs) {
      const d = doc.data();
      let nextJob =
        typeof d.nextJobEventTime === 'number' && d.nextJobEventTime > 0
          ? d.nextJobEventTime
          : null;

      const hired = Array.isArray(d.hiredDrivers) ? d.hiredDrivers : [];
      const fleet = Array.isArray(d.fleet) ? d.fleet : [];
      let satEarliest = null;

      for (const driver of hired) {
        const isAssigned = fleet.some(
          v =>
            (v.assignedDriverId && v.assignedDriverId === driver.driverId) ||
            (v.assignedDriverName && v.assignedDriverName === driver.name)
        );
        if (isAssigned) continue;

        const last = driver.lastSatisfactionUpdate || now;
        const sat = driver.jobSatisfaction ?? 150;

        if (sat <= 0) {
          if (typeof driver.satisfactionZeroSince === 'number') {
            const leaveAt = driver.satisfactionZeroSince + 24 * 60 * 60 * 1000;
            if (satEarliest === null || leaveAt < satEarliest) {
              satEarliest = leaveAt;
            }
          } else {
            if (satEarliest === null || now < satEarliest) {
              satEarliest = now;
            }
          }
        } else {
          const nextDrop = last + 3_600_000;
          const effective = nextDrop <= now ? now : nextDrop;
          if (satEarliest === null || effective < satEarliest) {
            satEarliest = effective;
          }
        }
      }

      if (satEarliest !== null) {
        if (nextJob === null || satEarliest < nextJob) {
          nextJob = satEarliest;
        }
      }

      if (nextJob) {
        result.push({
          email: doc.id,
          nextJobEventTime: nextJob,
        });
      }
    }

    return result;
  }

  /**
   * Persist runtime + apply money events.
   *
   * @param {string} email
   * @param {object} runtime
   * @param {Array}  moneyEvents
   * @param {object} [options]
   * @param {boolean} [options.forceSummarize] - Force a single summarized history entry
   */
  async commitRuntime(email, runtime, moneyEvents = [], options = {}) {
    const forceSummarize = options.forceSummarize === true;

    const taxiRef = this.db.collection('taxiStates').doc(email);
    const playerRef = this.db.collection('players').doc(email);

    const safeEvents = prepareMoneyEvents(moneyEvents);

    let finalBalance = 0;
    let eventsForClient = safeEvents;

    await this.db.runTransaction(async tx => {
      const playerSnap = await tx.get(playerRef);
      if (!playerSnap.exists) {
        throw new Error('Player not found');
      }

      const playerData = playerSnap.data();
      const currentBalance = playerData.balance || 0;
      let running = currentBalance;
      let totalDelta = 0;

      const hasAdvanced = hasAdvancedBookkeeping(playerData);

      // Decide whether to write detailed entries or a single summary
      const shouldSummarize =
        forceSummarize || !hasAdvanced || safeEvents.length <= 1;

      if (safeEvents.length === 0) {
        // No money movement
      } else if (shouldSummarize) {
        // Single summarized entry (used for offline flush / reconnect / basic bookkeeping)
        const totalAmount = safeEvents.reduce((sum, e) => sum + e.amount, 0);
        running += totalAmount;
        totalDelta = totalAmount;

        const jobCount = safeEvents.filter(e => e.amount > 0).length;
        const description =
          jobCount > 0
            ? `Taxi activity (${jobCount} jobs)`
            : 'Taxi activity';

        const txRef = playerRef.collection('transactions').doc();
        tx.set(txRef, {
          amount: totalAmount,
          description,
          balanceAfter: running,
          timestamp: admin.firestore.FieldValue.serverTimestamp(),
        });

        eventsForClient = [{ amount: totalAmount, description }];
      } else {
        // Detailed entries (Advanced Bookkeeping + live online jobs)
        for (const ev of safeEvents) {
          running += ev.amount;
          totalDelta += ev.amount;

          const txRef = playerRef.collection('transactions').doc();
          tx.set(txRef, {
            amount: ev.amount,
            description: ev.description,
            balanceAfter: running,
            timestamp: admin.firestore.FieldValue.serverTimestamp(),
          });
        }
      }

      if (totalDelta !== 0) {
        tx.update(playerRef, {
          balance: admin.firestore.FieldValue.increment(totalDelta),
        });
      }

      tx.set(taxiRef, runtime.toFirestore(), { merge: true });
      finalBalance = running;
    });

    // Always keep Redis in sync
    await this.saveToRedis(email, runtime);

    return { finalBalance, safeEvents: eventsForClient };
  }

  /**
   * Combined player + taxi transaction (used by fleet / hire / contract handlers).
   */
  async runPlayerAndTaxiTransaction(email, runtime, moneyEvents, playerMutator) {
    const taxiRef = this.db.collection('taxiStates').doc(email);
    const playerRef = this.db.collection('players').doc(email);

    const safeEvents = prepareMoneyEvents(moneyEvents);

    let finalBalance = 0;
    let eventsForClient = safeEvents;

    await this.db.runTransaction(async tx => {
      const playerSnap = await tx.get(playerRef);
      if (!playerSnap.exists) {
        throw new Error('Player not found');
      }

      const playerData = playerSnap.data();
      let currentBalance = playerData.balance || 0;
      let running = currentBalance;
      let totalDelta = 0;

      const hasAdvanced = hasAdvancedBookkeeping(playerData);

      if (hasAdvanced || safeEvents.length <= 1) {
        for (const ev of safeEvents) {
          running += ev.amount;
          totalDelta += ev.amount;

          const txRef = playerRef.collection('transactions').doc();
          tx.set(txRef, {
            amount: ev.amount,
            description: ev.description,
            balanceAfter: running,
            timestamp: admin.firestore.FieldValue.serverTimestamp(),
          });
        }
      } else {
        const totalAmount = safeEvents.reduce((sum, e) => sum + e.amount, 0);
        running += totalAmount;
        totalDelta += totalAmount;

        const jobCount = safeEvents.filter(e => e.amount > 0).length;
        const description =
          jobCount > 0
            ? `Taxi activity (${jobCount} jobs)`
            : 'Taxi activity';

        const txRef = playerRef.collection('transactions').doc();
        tx.set(txRef, {
          amount: totalAmount,
          description,
          balanceAfter: running,
          timestamp: admin.firestore.FieldValue.serverTimestamp(),
        });

        eventsForClient = [{ amount: totalAmount, description }];
      }

      // Allow the caller to mutate the player document (inventory, balance delta, etc.)
      const extra = playerMutator
        ? playerMutator(tx, playerRef, playerData, running)
        : { extraDelta: 0, extraDescription: null };

      if (extra && extra.extraDelta) {
        running += extra.extraDelta;
        totalDelta += extra.extraDelta;

        if (extra.extraDescription) {
          const txRef = playerRef.collection('transactions').doc();
          tx.set(txRef, {
            amount: extra.extraDelta,
            description: extra.extraDescription,
            balanceAfter: running,
            timestamp: admin.firestore.FieldValue.serverTimestamp(),
          });
        }
      }

      if (totalDelta !== 0) {
        tx.update(playerRef, {
          balance: admin.firestore.FieldValue.increment(totalDelta),
        });
      }

      tx.set(taxiRef, runtime.toFirestore(), { merge: true });
      finalBalance = running;
    });

    // Keep Redis in sync
    await this.saveToRedis(email, runtime);

    return { finalBalance, safeEvents: eventsForClient };
  }
}

module.exports = { TaxiRepository };