'use strict';

const admin = require('firebase-admin');
const { prepareMoneyEvents } = require('../domain/formulas');

/**
 * All Firestore I/O for the taxi system lives here.
 */
class TaxiRepository {
  constructor(db) {
    this.db = db;
  }

  async loadTaxiState(email) {
    const snap = await this.db.collection('taxiStates').doc(email).get();
    if (!snap.exists) return null;
    return snap.data();
  }

  async ensureTaxiState(email, initial = {}) {
    const ref = this.db.collection('taxiStates').doc(email);
    const snap = await ref.get();
    if (snap.exists) return snap.data();

    const data = {
      fleet: [],
      hiredDrivers: [],
      scoutedDrivers: [],
      nextJobEventTime: null,
      updatedAt: Date.now(),
      ...initial,
    };
    await ref.set(data);
    return data;
  }

  /**
   * Lightweight rebuild helper.
   * Returns every taxiStates document that currently has at least one
   * pending job/contract/satisfaction event. Also forces discovery of
   * already-expired leave times so offline drivers leave on time.
   */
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

    // Always recompute the earliest satisfaction event from the real data.
    // This is the core fix for the offline discovery hole.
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
          // Force immediate process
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

    // Take the earliest of the stored timestamp and the freshly calculated one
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
   * Atomically:
   * 1. Write the new taxi state
   * 2. Apply balance delta
   * 3. Write one transaction document per money event (with safety valve)
   *
   * @returns {{ finalBalance: number, safeEvents: Array }}
   */
  async commitRuntime(email, runtime, moneyEvents = []) {
    const taxiRef = this.db.collection('taxiStates').doc(email);
    const playerRef = this.db.collection('players').doc(email);

    const safeEvents = prepareMoneyEvents(moneyEvents);

    let finalBalance = 0;

    await this.db.runTransaction(async tx => {
      const playerSnap = await tx.get(playerRef);
      if (!playerSnap.exists) {
        throw new Error('Player not found');
      }

      const currentBalance = playerSnap.data().balance || 0;
      let running = currentBalance;
      let totalDelta = 0;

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

      if (totalDelta !== 0) {
        tx.update(playerRef, {
          balance: admin.firestore.FieldValue.increment(totalDelta),
        });
      }

      tx.set(taxiRef, runtime.toFirestore(), { merge: true });
      finalBalance = running;
    });

    return { finalBalance, safeEvents };
  }

  /**
   * Used by handlers that also need to touch the player document
   * (inventory moves, scouting cost, etc.).
   *
   * @returns {{ finalBalance: number, safeEvents: Array }}
   */
  async runPlayerAndTaxiTransaction(email, runtime, moneyEvents, playerMutator) {
    const taxiRef = this.db.collection('taxiStates').doc(email);
    const playerRef = this.db.collection('players').doc(email);

    const safeEvents = prepareMoneyEvents(moneyEvents);

    let finalBalance = 0;

    await this.db.runTransaction(async tx => {
      const playerSnap = await tx.get(playerRef);
      if (!playerSnap.exists) {
        throw new Error('Player not found');
      }

      const playerData = playerSnap.data();
      let currentBalance = playerData.balance || 0;
      let running = currentBalance;
      let totalDelta = 0;

      // Taxi money events first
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

      // Let the caller mutate the player document (inventory, extra cost, etc.)
      const extra = playerMutator
        ? playerMutator(tx, playerRef, playerData, running)
        : { extraDelta: 0, extraDescription: null };

      if (extra.extraDelta) {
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

    return { finalBalance, safeEvents };
  }
}

module.exports = { TaxiRepository };