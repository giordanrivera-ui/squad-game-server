'use strict';

const { generateRandomDriver } = require('../../drivers'); // adjust path if needed
const { TaxiRuntime } = require('../domain/TaxiRuntime');
const { scheduler } = require('../infrastructure/Scheduler');
const { TaxiRepository } = require('../infrastructure/TaxiRepository');
const { CONTRACT_OPTIONS_HOURS } = require('../constants');

class TaxiService {
  constructor() {
    this.db = null;
    this.onlineSockets = null;
    this.repo = null;

    /** @type {Map<string, Promise>} */
    this._locks = new Map();
  }

  // ------------------------------------------------------------------
  // Lock helper
  // ------------------------------------------------------------------
  _withLock(email, fn) {
    const previous = this._locks.get(email) || Promise.resolve();

    let release;
    const current = new Promise(resolve => {
      release = resolve;
    });

    const chained = previous.then(() => current);
    this._locks.set(email, chained);

    return previous.then(async () => {
      try {
        return await fn();
      } finally {
        release();
        if (this._locks.get(email) === chained) {
          this._locks.delete(email);
        }
      }
    });
  }

  // ------------------------------------------------------------------
  // Online check + release helpers
  // ------------------------------------------------------------------
  _isPlayerOnline(email) {
    if (!this.onlineSockets) return false;
    for (const socket of this.onlineSockets.values()) {
      if (socket.data && socket.data.email === email) return true;
    }
    return false;
  }

  _maybeReleaseRuntime(email) {
    if (!this._isPlayerOnline(email)) {
      scheduler.unregisterRuntime(email);
    }
  }

  // ------------------------------------------------------------------
  // Resync after a failed commit
  // ------------------------------------------------------------------
  async _resyncRuntime(email) {
    try {
      const data = await this.repo.loadTaxiState(email);
      if (!data) {
        scheduler.unregisterRuntime(email);
        scheduler.notifyJobChanged(email, null);
        return;
      }

      const old = scheduler.runtimes.get(email);
      const runtime = new TaxiRuntime(email, {
        ...data,
        displayName: old?.displayName || data.displayName || null,
      });

      scheduler.runtimes.set(email, runtime);
      scheduler.notifyJobChanged(email, runtime.nextJobEventTime);
    } catch (err) {
      console.error(`[TAXI RESYNC] ${email}:`, err);
    }
  }

  // ------------------------------------------------------------------
  // Bootstrap
  // ------------------------------------------------------------------
  async start(db, { onlineSockets }) {
    this.db = db;
    this.onlineSockets = onlineSockets;
    this.repo = new TaxiRepository(db);

    scheduler.onJobDue = (email, now) => this._onJobDue(email, now);

    await this.rebuildPendingTimestamps();

    // Start the periodic cleanup of abandoned accounts
    scheduler.startCleanup();

    console.log('[TAXI] Contract + Satisfaction taxi service started');
  }

  async rebuildPendingTimestamps() {
    console.log('[TAXI] Rebuilding pending timestamps…');
    const entries = await this.repo.getAllPendingTimestamps();

    for (const { email, nextJobEventTime } of entries) {
      scheduler.notifyJobChanged(email, nextJobEventTime);
    }

    console.log(`[TAXI] Restored ${entries.length} players with pending events`);

    // Force-process any that are already overdue (including expired leaves)
    const now = Date.now();
    const overdue = entries.filter(e => e.nextJobEventTime <= now);
    if (overdue.length > 0) {
      console.log(`[TAXI] Force-processing ${overdue.length} overdue leave/job event(s)…`);
      const PROCESS_CONCURRENCY = 15;
      for (let i = 0; i < overdue.length; i += PROCESS_CONCURRENCY) {
        const batch = overdue.slice(i, i + PROCESS_CONCURRENCY);
        await Promise.all(
          batch.map(({ email }) => this._onJobDue(email, now))
        );
      }
    }
  }

  // ------------------------------------------------------------------
  // Runtime loading
  // ------------------------------------------------------------------
  async getOrCreateRuntime(email, displayName = null) {
    let runtime = scheduler.runtimes.get(email);
    if (runtime) {
      if (displayName) runtime.displayName = displayName;
      return runtime;
    }

    const data = await this.repo.ensureTaxiState(email, {
      displayName: displayName || null,
    });

    runtime = new TaxiRuntime(email, { ...data, displayName });
    scheduler.registerRuntime(runtime);
    return runtime;
  }

  async _loadRuntimeForTick(email) {
    let runtime = scheduler.runtimes.get(email);
    if (runtime) return runtime;

    const data = await this.repo.loadTaxiState(email);
    if (!data) return null;

    runtime = new TaxiRuntime(email, data);
    scheduler.runtimes.set(email, runtime);
    return runtime;
  }

  // ------------------------------------------------------------------
  // Core advancement
  // ------------------------------------------------------------------
  async _onJobDue(email, now) {
    await this._withLock(email, async () => {
      const runtime = await this._loadRuntimeForTick(email);
      if (!runtime) {
        scheduler.notifyJobChanged(email, null);
        return;
      }

      const jobEvents = runtime.advanceJobs(now);
      const leftDrivers = runtime.advanceSatisfaction(now);

      // force refresh after both advances
      runtime.nextJobEventTime = runtime.getEarliestJobEventTime();
      scheduler.notifyJobChanged(email, runtime.nextJobEventTime);

      try {
        const { finalBalance, safeEvents } = await this.repo.commitRuntime(
          email,
          runtime,
          jobEvents
        );
        this._emitLive(runtime, safeEvents, finalBalance, leftDrivers);
      } catch (err) {
        console.error(`[TAXI JOB COMMIT] ${email}:`, err);
        await this._resyncRuntime(email);
      } finally {
        this._maybeReleaseRuntime(email);
      }
    });
  }

  // ------------------------------------------------------------------
  // Live emission – HARDENED with email fallback
  // ------------------------------------------------------------------
  _emitLive(runtime, moneyEvents = [], finalBalance = null, leftDrivers = []) {
    if (!this.onlineSockets) return;

    // Prefer displayName, fall back to searching by email
    let socket = null;
    if (runtime.displayName) {
      socket = this.onlineSockets.get(runtime.displayName);
    }
    if (!socket) {
      for (const s of this.onlineSockets.values()) {
        if (s.data && s.data.email === runtime.email) {
          socket = s;
          if (s.data.displayName) {
            runtime.displayName = s.data.displayName;
          }
          break;
        }
      }
    }
    if (!socket) return;

    socket.emit('taxi-update', {
      fleet: runtime.fleet,
      hiredDrivers: runtime.hiredDrivers,
      scoutedDrivers: runtime.scoutedDrivers,
      nextJobEventTime: runtime.nextJobEventTime,
      effectiveBalance: finalBalance,
    });

    if (moneyEvents.length && finalBalance != null) {
      let running =
        finalBalance - moneyEvents.reduce((s, e) => s + e.amount, 0);

      for (const ev of moneyEvents) {
        running += ev.amount;
        socket.emit('new-transaction', {
          amount: ev.amount,
          description: ev.description,
          balanceAfter: running,
        });
      }
    }

    if (leftDrivers.length > 0) {
      const names = leftDrivers.map(d => d.name).join(', ');
      socket.emit('fleet-result', {
        success: true,
        message: `${names} left your roster due to low job satisfaction.`,
      });
    }

    this.db
      .collection('players')
      .doc(runtime.email)
      .get()
      .then(snap => {
        if (snap.exists) {
          socket.emit('update-stats', snap.data());
        }
      })
      .catch(() => {});
  }

  // ------------------------------------------------------------------
  // Login / reconnect catch-up – ALWAYS emits state
  // ------------------------------------------------------------------
  async processOverdueForPlayer(email, onlineSockets, displayName = null, emitLive = true) {
  if (!email) return null;
  if (onlineSockets) this.onlineSockets = onlineSockets;

  return await this._withLock(email, async () => {
    const runtime = await this.getOrCreateRuntime(email, displayName);
    const now = Date.now();

    const jobEvents = runtime.advanceJobs(now);
    const leftDrivers = runtime.advanceSatisfaction(now);

    runtime.nextJobEventTime = runtime.getEarliestJobEventTime();

    let finalBalance = null;
    let safeEvents = [];

    try {
      const result = await this.repo.commitRuntime(email, runtime, jobEvents);
      finalBalance = result.finalBalance;
      safeEvents = result.safeEvents;

      scheduler.notifyJobChanged(email, runtime.nextJobEventTime);

      if (emitLive) {
        this._emitLive(runtime, safeEvents, finalBalance, leftDrivers);
      }
    } catch (err) {
      console.error(`[TAXI OVERDUE COMMIT] ${email}:`, err);
      await this._resyncRuntime(email);

      if (emitLive) {
        const recovered = scheduler.runtimes.get(email);
        if (recovered) {
          this._emitLive(recovered, [], null, []);
        }
      }
    }

    // Always return the data the caller needs (even when emitLive === false)
    return {
      runtime,
      finalBalance,
      leftDrivers,
    };
  });
}

  // ------------------------------------------------------------------
  // Handlers
  // ------------------------------------------------------------------

  async handleAssignToFleet(db, socket, vehicle) {
    const email = socket.data.email;
    if (!email || !vehicle?.name) {
      socket.emit('fleet-result', { success: false, message: 'Invalid vehicle' });
      return;
    }

    try {
      await this._withLock(email, async () => {
        const runtime = await this.getOrCreateRuntime(
          email,
          socket.data.displayName
        );

        const playerSnap = await this.db.collection('players').doc(email).get();
        if (!playerSnap.exists) throw new Error('Player not found');

        const inventory = playerSnap.data().inventory || [];
        const idx = inventory.findIndex(
          v =>
            v.name === vehicle.name &&
            v.power === vehicle.power &&
            (v.health ?? 100) === (vehicle.health ?? 100)
        );
        if (idx === -1) throw new Error('Vehicle not found in inventory');

        const moved = inventory[idx];
        runtime.assignVehicleToFleet(moved);

        const { finalBalance, safeEvents } = await this.repo.runPlayerAndTaxiTransaction(
          email,
          runtime,
          [],
          (tx, playerRef, playerData) => {
            const inv = playerData.inventory || [];
            const i = inv.findIndex(
              v =>
                v.name === vehicle.name &&
                v.power === vehicle.power &&
                (v.health ?? 100) === (vehicle.health ?? 100)
            );
            if (i === -1) throw new Error('Vehicle not found in inventory');

            const newInventory = [...inv];
            newInventory.splice(i, 1);
            tx.update(playerRef, { inventory: newInventory });

            return { extraDelta: 0 };
          }
        );

        scheduler.notifyJobChanged(email, runtime.nextJobEventTime);
        this._emitLive(runtime, safeEvents, finalBalance);

        socket.emit('fleet-result', {
          success: true,
          message: `${vehicle.name} assigned to your taxi fleet!`,
        });
      });
    } catch (err) {
      console.error('[ASSIGN-TO-FLEET]', err);
      await this._resyncRuntime(email);
      socket.emit('fleet-result', {
        success: false,
        message: err.message || 'Failed to assign vehicle',
      });
    }
  }

  async handleRemoveFromFleet(db, socket, payload) {
    const email = socket.data.email;
    if (!email) return;

    let items = payload?.vehicles || payload;
    if (!Array.isArray(items)) items = [items];
    if (!items.length) {
      socket.emit('fleet-result', {
        success: false,
        message: 'No vehicles selected',
      });
      return;
    }

    try {
      await this._withLock(email, async () => {
        const runtime = await this.getOrCreateRuntime(
          email,
          socket.data.displayName
        );
        const keys = new Set(
          items.map(i => `${i.name}|${i.power}|${i.health ?? 100}`)
        );

        const removed = runtime.removeVehiclesFromFleet(keys);
        if (!removed.length) {
          throw new Error('No matching vehicles found');
        }

        const { finalBalance, safeEvents } = await this.repo.runPlayerAndTaxiTransaction(
          email,
          runtime,
          [],
          (tx, playerRef, playerData) => {
            const newInventory = [
              ...(playerData.inventory || []),
              ...removed,
            ];
            tx.update(playerRef, { inventory: newInventory });
            return { extraDelta: 0 };
          }
        );

        scheduler.notifyJobChanged(email, runtime.nextJobEventTime);
        this._emitLive(runtime, safeEvents, finalBalance);

        socket.emit('fleet-result', {
          success: true,
          message: `${removed.length} vehicle(s) moved back to inventory`,
        });
      });
    } catch (err) {
      console.error('[REMOVE-FROM-FLEET]', err);
      await this._resyncRuntime(email);
      socket.emit('fleet-result', {
        success: false,
        message: err.message || 'Failed to remove vehicles',
      });
    }
  }

  async handleScoutDrivers(db, socket, count) {
    const email = socket.data.email;
    if (!email || typeof count !== 'number' || count < 1) return;

    const playerSnap = await this.db.collection('players').doc(email).get();
    if (!playerSnap.exists) return;
    const p = playerSnap.data();

    let minDrivingSkill = 1;
    let maxDrivingSkill = 32;
    const now = Date.now();

    if (p.completedCourses) {
      const hasBasic = p.completedCourses.some(
        c => c.id === 'hr-research' && c.completionTime <= now
      );
      const hasAdvanced = p.completedCourses.some(
        c => c.id === 'hr-research-advanced' && c.completionTime <= now
      );
      const hasExceptional = p.completedCourses.some(
        c => c.id === 'hr-research-exceptional' && c.completionTime <= now
      );

      if (hasExceptional) {
        minDrivingSkill = 14;
        maxDrivingSkill = 38;
      } else if (hasAdvanced) {
        minDrivingSkill = 10;
        maxDrivingSkill = 35;
      } else if (hasBasic) {
        minDrivingSkill = 5;
      }
    }

    const totalCost = count * 20;

    try {
      await this._withLock(email, async () => {
        const runtime = await this.getOrCreateRuntime(
          email,
          socket.data.displayName
        );

        const newDrivers = [];
        for (let i = 0; i < count; i++) {
          newDrivers.push(
            generateRandomDriver(p.location, minDrivingSkill, maxDrivingSkill)
          );
        }

        const originalScouted = runtime.scoutedDrivers.slice();
        runtime.scoutedDrivers = [...runtime.scoutedDrivers, ...newDrivers];

        try {
          const { finalBalance, safeEvents } = await this.repo.runPlayerAndTaxiTransaction(
            email,
            runtime,
            [],
            (tx, playerRef, playerData) => {
              if ((playerData.balance || 0) < totalCost) {
                throw new Error('NOT_ENOUGH_MONEY');
              }
              return {
                extraDelta: -totalCost,
                extraDescription: `Scouted ${count} Driver${count > 1 ? 's' : ''}`,
              };
            }
          );

          this._emitLive(runtime, safeEvents, finalBalance);

          socket.emit('fleet-result', {
            success: true,
            message: `Successfully scouted ${count} driver${count > 1 ? 's' : ''}!`,
          });
        } catch (innerErr) {
          runtime.scoutedDrivers = originalScouted;
          throw innerErr;
        }
      });
    } catch (err) {
      if (err.message === 'NOT_ENOUGH_MONEY') {
        socket.emit('fleet-result', {
          success: false,
          message: 'Not enough money to scout drivers.',
        });
        return;
      }

      await this._resyncRuntime(email);
      console.error('[SCOUT]', err);
      socket.emit('fleet-result', {
        success: false,
        message: err.message || 'Failed to scout drivers',
      });
    }
  }

  async handleClearScoutedDrivers(db, socket) {
    const email = socket.data.email;
    if (!email) return;

    try {
      await this._withLock(email, async () => {
        const runtime = await this.getOrCreateRuntime(
          email,
          socket.data.displayName
        );
        runtime.scoutedDrivers = [];
        const { finalBalance, safeEvents } = await this.repo.commitRuntime(
          email,
          runtime,
          []
        );
        this._emitLive(runtime, safeEvents, finalBalance);

        socket.emit('fleet-result', {
          success: true,
          message: 'Scouted drivers cleared.',
        });
      });
    } catch (err) {
      console.error('[CLEAR-SCOUTED]', err);
      await this._resyncRuntime(email);
      socket.emit('fleet-result', {
        success: false,
        message: err.message || 'Failed to clear scouted drivers',
      });
    }
  }

  async handleAssignDriverToVehicle(db, socket, data) {
    const email = socket.data.email;
    if (!email || !data.vehicle || data.contractHours == null) {
      socket.emit('fleet-result', {
        success: false,
        message: 'Missing vehicle or contract length',
      });
      return;
    }

    const contractHours = Number(data.contractHours);
    if (!CONTRACT_OPTIONS_HOURS.includes(contractHours)) {
      socket.emit('fleet-result', {
        success: false,
        message: 'Invalid contract length',
      });
      return;
    }

    try {
      await this._withLock(email, async () => {
        const runtime = await this.getOrCreateRuntime(
          email,
          socket.data.displayName
        );
        const fleetId = data.vehicle.fleetId;
        const driverKey = data.driverId || data.driverName;

        const { cost, driverName } = runtime.assignDriverToVehicle(
          fleetId,
          driverKey,
          contractHours
        );

        const { finalBalance, safeEvents } = await this.repo.runPlayerAndTaxiTransaction(
          email,
          runtime,
          [],
          (tx, playerRef, playerData) => {
            if ((playerData.balance || 0) < cost) {
              throw new Error('NOT_ENOUGH_MONEY');
            }
            return {
              extraDelta: -cost,
              extraDescription: `Driver contract (${driverName}, ${contractHours}h)`,
            };
          }
        );

        scheduler.notifyJobChanged(email, runtime.nextJobEventTime);
        this._emitLive(runtime, safeEvents, finalBalance);

        socket.emit('fleet-result', {
          success: true,
          message: `${driverName} signed for ${contractHours}h (paid $${cost})`,
        });
      });
    } catch (err) {
      if (err.message === 'NOT_ENOUGH_MONEY') {
        socket.emit('fleet-result', {
          success: false,
          message: 'Not enough money for this contract.',
        });
        return;
      }
      console.error('[ASSIGN-DRIVER]', err);
      await this._resyncRuntime(email);
      socket.emit('fleet-result', {
        success: false,
        message: err.message || 'Failed to assign driver',
      });
    }
  }

  async handleUnassignDriverFromVehicle(db, socket, data) {
    const email = socket.data.email;
    if (!email || (!data.driverId && !data.driverName)) return;

    try {
      await this._withLock(email, async () => {
        const runtime = await this.getOrCreateRuntime(
          email,
          socket.data.displayName
        );
        runtime.unassignDriver(data.driverId || data.driverName);
        const { finalBalance, safeEvents } = await this.repo.commitRuntime(
          email,
          runtime,
          []
        );
        scheduler.notifyJobChanged(email, runtime.nextJobEventTime);
        this._emitLive(runtime, safeEvents, finalBalance);

        socket.emit('fleet-result', {
          success: true,
          message: 'Driver unassigned from vehicle.',
        });
      });
    } catch (err) {
      console.error('[UNASSIGN]', err);
      await this._resyncRuntime(email);
      socket.emit('fleet-result', {
        success: false,
        message: err.message || 'Failed to unassign driver',
      });
    }
  }

  async handleHireDrivers(db, socket, payload) {
    const email = socket.data.email;
    if (!email) return;

    let driversToHire = payload;
    if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
      driversToHire = payload.drivers || payload;
    }
    if (!Array.isArray(driversToHire) || !driversToHire.length) return;

    try {
      await this._withLock(email, async () => {
        const runtime = await this.getOrCreateRuntime(
          email,
          socket.data.displayName
        );
        runtime.hireDrivers(driversToHire);
        const { finalBalance, safeEvents } = await this.repo.commitRuntime(
          email,
          runtime,
          []
        );

        // CRITICAL: notify scheduler so satisfaction decay starts immediately
        scheduler.notifyJobChanged(email, runtime.nextJobEventTime);
        this._emitLive(runtime, safeEvents, finalBalance);

        socket.emit('fleet-result', {
          success: true,
          message: `Hired ${driversToHire.length} driver${
            driversToHire.length > 1 ? 's' : ''
          }!`,
        });
      });
    } catch (err) {
      console.error('[HIRE]', err);
      await this._resyncRuntime(email);
      socket.emit('fleet-result', {
        success: false,
        message: err.message || 'Failed to hire drivers',
      });
    }
  }

  async handleFireDrivers(db, socket, payload) {
    const email = socket.data.email;
    if (!email) return;

    let driversToFire = payload;
    if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
      driversToFire = payload.drivers || payload;
    }
    if (!Array.isArray(driversToFire) || !driversToFire.length) return;

    try {
      await this._withLock(email, async () => {
        const runtime = await this.getOrCreateRuntime(
          email,
          socket.data.displayName
        );
        const ids = driversToFire.map(d => d.driverId).filter(Boolean);
        runtime.fireDrivers(ids);
        const { finalBalance, safeEvents } = await this.repo.commitRuntime(
          email,
          runtime,
          []
        );
        scheduler.notifyJobChanged(email, runtime.nextJobEventTime);
        this._emitLive(runtime, safeEvents, finalBalance);

        socket.emit('fleet-result', {
          success: true,
          message: `Fired ${driversToFire.length} driver${
            driversToFire.length > 1 ? 's' : ''
          }!`,
        });
      });
    } catch (err) {
      console.error('[FIRE]', err);
      await this._resyncRuntime(email);
      socket.emit('fleet-result', {
        success: false,
        message: err.message || 'Failed to fire drivers',
      });
    }
  }

  // ------------------------------------------------------------------
  // Socket registration + disconnect
  // ------------------------------------------------------------------
  registerHandlers(socket, { db }) {
    socket.on('assign-to-fleet', async vehicle => {
      await this.handleAssignToFleet(db, socket, vehicle);
    });
    socket.on('remove-from-fleet', async payload => {
      await this.handleRemoveFromFleet(db, socket, payload);
    });
    socket.on('scout-drivers', async count => {
      await this.handleScoutDrivers(db, socket, count);
    });
    socket.on('clear-scouted-drivers', async () => {
      await this.handleClearScoutedDrivers(db, socket);
    });
    socket.on('assign-driver-to-vehicle', async data => {
      await this.handleAssignDriverToVehicle(db, socket, data);
    });
    socket.on('unassign-driver-from-vehicle', async data => {
      await this.handleUnassignDriverFromVehicle(db, socket, data);
    });
    socket.on('hire-drivers', async payload => {
      await this.handleHireDrivers(db, socket, payload);
    });
    socket.on('fire-drivers', async payload => {
      await this.handleFireDrivers(db, socket, payload);
    });

    // Safety-net request from client
    socket.on('request-taxi-state', async () => {
      const email = socket.data.email;
      if (!email) return;
      await this.processOverdueForPlayer(
        email,
        this.onlineSockets,
        socket.data.displayName
      );
    });
  }

  async onPlayerDisconnect(email) {
    if (!email) return;

    await this._withLock(email, async () => {
      const runtime = scheduler.runtimes.get(email);
      if (runtime) {
        try {
          await this.repo.commitRuntime(email, runtime, []);
        } catch (err) {
          console.error(`[TAXI DISCONNECT COMMIT] ${email}:`, err);
          await this._resyncRuntime(email);
        }
      }
      scheduler.unregisterRuntime(email);
    });
  }
}

const taxiService = new TaxiService();
module.exports = { TaxiService, taxiService };