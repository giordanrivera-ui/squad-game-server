'use strict';

const { getBaseCooldown, generateJobDurationSeconds, calculatePayout, calculateExpGained, getContractCost } = require('./formulas');
const {
  DEFAULT_JOB_SATISFACTION,
  SATISFACTION_DECAY_PER_HOUR,
  SATISFACTION_ZERO_GRACE_MS,
  CONTRACT_OPTIONS_HOURS,
  MAX_FLEET_SIZE,
  MAX_CYCLES_PER_VEHICLE,
} = require('../constants');

/**
 * Pure in-memory representation of one player's taxi empire.
 * Zero side effects. All advancement is deterministic given `now`.
 */
class TaxiRuntime {
  /**
   * @param {string} email
   * @param {object} data
   */
  constructor(email, data = {}) {
    this.email = email;
    this.displayName = data.displayName || null;

    this.fleet = Array.isArray(data.fleet)
      ? data.fleet.map(v => ({ ...v }))
      : [];

    this.hiredDrivers = Array.isArray(data.hiredDrivers)
      ? data.hiredDrivers.map(d => ({
          jobSatisfaction: DEFAULT_JOB_SATISFACTION,
          lastSatisfactionUpdate: Date.now(),
          satisfactionZeroSince: null,
          ...d,
        }))
      : [];

    this.scoutedDrivers = Array.isArray(data.scoutedDrivers)
      ? data.scoutedDrivers.map(d => ({ ...d }))
      : [];

    this.nextJobEventTime =
      typeof data.nextJobEventTime === 'number' ? data.nextJobEventTime : null;
  }

  // ------------------------------------------------------------------
  // Pure helpers
  // ------------------------------------------------------------------

  getEarliestSatisfactionEventTime(now = Date.now()) {
  let earliest = null;

  for (const driver of this.hiredDrivers) {
    const isAssigned = this.fleet.some(
      v =>
        (v.assignedDriverId && v.assignedDriverId === driver.driverId) ||
        (v.assignedDriverName && v.assignedDriverName === driver.name)
    );
    if (isAssigned) continue;

    const last = driver.lastSatisfactionUpdate || now;
    const sat = driver.jobSatisfaction ?? DEFAULT_JOB_SATISFACTION;

    // Case 1: already at 0 → schedule the leave time
    if (sat <= 0) {
      if (typeof driver.satisfactionZeroSince === 'number') {
        const leaveAt = driver.satisfactionZeroSince + SATISFACTION_ZERO_GRACE_MS;
        if (earliest === null || leaveAt < earliest) {
          earliest = leaveAt;
        }
      } else {
        // Safety: force a process if somehow at 0 without a timestamp
        if (earliest === null || now < earliest) {
          earliest = now;
        }
      }
      continue;
    }

    // Case 2: still has points
    const nextDrop = last + 3_600_000;

    // KEY FIX: if the drop is already overdue, report `now`
    // so the scheduler knows work is waiting
    const effective = nextDrop <= now ? now : nextDrop;

    if (earliest === null || effective < earliest) {
      earliest = effective;
    }
  }

  return earliest;
}

  getEarliestJobEventTime() {
    if (!this.fleet.length && !this.hiredDrivers.length) return null;

    const times = [];

    for (const v of this.fleet) {
      if (!v.assignedDriverId && !v.assignedDriverName) continue;

      if (typeof v.contractEndTime === 'number' && v.contractEndTime > 0) {
        times.push(v.contractEndTime);
      }

      if (
        v.status === 'Job ongoing' &&
        typeof v.jobEndTime === 'number' &&
        v.jobEndTime > 0
      ) {
        times.push(v.jobEndTime);
      } else if (typeof v.nextCustomerTime === 'number' && v.nextCustomerTime > 0) {
        times.push(v.nextCustomerTime);
      }
    }

    const jobEarliest = times.length ? Math.min(...times) : null;
    const satEarliest = this.getEarliestSatisfactionEventTime();

    if (jobEarliest == null) return satEarliest;
    if (satEarliest == null) return jobEarliest;
    return Math.min(jobEarliest, satEarliest);
  }

  hasActiveJobs() {
    return this.fleet.some(v => v.assignedDriverId || v.assignedDriverName);
  }

  // ------------------------------------------------------------------
  // Contract expiry
  // ------------------------------------------------------------------

  _endExpiredContracts(now) {
    for (const vehicle of this.fleet) {
      if (!vehicle.contractEndTime || now < vehicle.contractEndTime) continue;

      // If the driver is still in the middle of a job, let them finish it.
      // We will force-unassign only after that job completes.
      if (vehicle.status === 'Job ongoing') {
        continue;
      }

      // Contract has ended and the vehicle is idle → unassign now
      const driver = this.hiredDrivers.find(
        d =>
          (vehicle.assignedDriverId && d.driverId === vehicle.assignedDriverId) ||
          (vehicle.assignedDriverName && d.name === vehicle.assignedDriverName)
      );
      if (driver) {
        driver.lastSatisfactionUpdate = now;
      }

      delete vehicle.assignedDriverId;
      delete vehicle.assignedDriverName;
      delete vehicle.status;
      delete vehicle.jobEndTime;
      delete vehicle.nextCustomerTime;
      delete vehicle.jobDurationSeconds;
      delete vehicle.contractEndTime;
      delete vehicle.contractHours;
    }
  }

  // ------------------------------------------------------------------
  // Job advancement (multi-cycle catch-up)
  // ------------------------------------------------------------------

  advanceJobs(now) {
    const events = [];
    if (!this.fleet.length) {
      this.nextJobEventTime = this.getEarliestJobEventTime();
      return events;
    }

    this._endExpiredContracts(now);

    for (const vehicle of this.fleet) {
      if (!vehicle.assignedDriverId && !vehicle.assignedDriverName) continue;

      // Skip if contract already ended and vehicle is idle
      if (vehicle.contractEndTime && now >= vehicle.contractEndTime && vehicle.status !== 'Job ongoing') {
        continue;
      }

      let driver = this.hiredDrivers.find(d => d.driverId === vehicle.assignedDriverId);
      if (!driver && vehicle.assignedDriverName) {
        driver = this.hiredDrivers.find(d => d.name === vehicle.assignedDriverName);
      }
      if (!driver) continue;

      const skill = driver.drivingSkill || 1;
      const baseCooldown = getBaseCooldown(skill);

      let cyclesThisVehicle = 0;   // ← counter for this vehicle

      // ---------- Finding customer ----------
      if (vehicle.status === 'Finding customer' || !vehicle.status) {
        if (!vehicle.nextCustomerTime) {
          vehicle.nextCustomerTime = now + baseCooldown * 1000;
        }

        while (
          vehicle.nextCustomerTime &&
          vehicle.nextCustomerTime <= now &&
          cyclesThisVehicle < MAX_CYCLES_PER_VEHICLE
        ) {
          // Do not start a new job if the contract has already ended
          if (vehicle.contractEndTime && vehicle.nextCustomerTime >= vehicle.contractEndTime) {
            break;
          }

          vehicle.status = 'Job ongoing';
          const jobSeconds = generateJobDurationSeconds();
          vehicle.jobEndTime = vehicle.nextCustomerTime + jobSeconds * 1000;
          vehicle.jobDurationSeconds = jobSeconds;
          delete vehicle.nextCustomerTime;

          cyclesThisVehicle++;

          if (vehicle.jobEndTime <= now) {
            this._completeJob(vehicle, driver, events, now);

            // After completion the vehicle may have been unassigned
            if (!vehicle.assignedDriverId && !vehicle.assignedDriverName) {
              break;
            }

            vehicle.status = 'Finding customer';
            vehicle.nextCustomerTime = vehicle.jobEndTime + baseCooldown * 1000;
            delete vehicle.jobEndTime;
            delete vehicle.jobDurationSeconds;
          } else {
            break;
          }
        }
      }

      // ---------- Job ongoing ----------
      else if (vehicle.status === 'Job ongoing' && vehicle.jobEndTime) {
        while (
          vehicle.jobEndTime <= now &&
          cyclesThisVehicle < MAX_CYCLES_PER_VEHICLE
        ) {
          this._completeJob(vehicle, driver, events, now);
          cyclesThisVehicle++;

          // After completion the vehicle may have been unassigned
          if (!vehicle.assignedDriverId && !vehicle.assignedDriverName) {
            break;
          }

          vehicle.status = 'Finding customer';
          vehicle.nextCustomerTime = vehicle.jobEndTime + baseCooldown * 1000;
          delete vehicle.jobEndTime;
          delete vehicle.jobDurationSeconds;

          if (vehicle.nextCustomerTime > now) break;

          // Do not start a new job if the contract has already ended
          if (vehicle.contractEndTime && vehicle.nextCustomerTime >= vehicle.contractEndTime) {
            break;
          }

          vehicle.status = 'Job ongoing';
          const jobSeconds = generateJobDurationSeconds();
          vehicle.jobEndTime = vehicle.nextCustomerTime + jobSeconds * 1000;
          vehicle.jobDurationSeconds = jobSeconds;
          delete vehicle.nextCustomerTime;
        }
      }
    }

    this.nextJobEventTime = this.getEarliestJobEventTime();
    return events;
  }

  _completeJob(vehicle, driver, events, now) {
    const seconds = vehicle.jobDurationSeconds || 420;
    const skill = driver.drivingSkill || 1;
    const money = calculatePayout(seconds, skill);

    events.push({
      amount: money,
      description: `Taxi Job Payout (${driver.name} on ${vehicle.name})`,
    });

    const expGained = calculateExpGained(seconds);
    if (!driver.vehicleExperience) driver.vehicleExperience = {};
    driver.vehicleExperience[vehicle.name] =
      (driver.vehicleExperience[vehicle.name] || 0) + expGained;

    // If the contract already ended, this was the last job → unassign now
    if (vehicle.contractEndTime && now >= vehicle.contractEndTime) {
      driver.lastSatisfactionUpdate = now;

      delete vehicle.assignedDriverId;
      delete vehicle.assignedDriverName;
      delete vehicle.status;
      delete vehicle.jobEndTime;
      delete vehicle.nextCustomerTime;
      delete vehicle.jobDurationSeconds;
      delete vehicle.contractEndTime;
      delete vehicle.contractHours;
    }
  }

  // ------------------------------------------------------------------
  // Satisfaction decay + auto-leave  (EXACT-TIME VERSION)
  // ------------------------------------------------------------------

  advanceSatisfaction(now) {
    const left = [];

    for (let i = this.hiredDrivers.length - 1; i >= 0; i--) {
      const driver = this.hiredDrivers[i];

      const isAssigned = this.fleet.some(
        v =>
          (v.assignedDriverId && v.assignedDriverId === driver.driverId) ||
          (v.assignedDriverName && v.assignedDriverName === driver.name)
      );

      if (isAssigned) {
        driver.lastSatisfactionUpdate = now;
        driver.satisfactionZeroSince = null;
        continue;
      }

      const last = driver.lastSatisfactionUpdate || now;

      // How many full hours have actually passed?
      const hoursPassed = Math.floor((now - last) / 3_600_000);
      if (hoursPassed <= 0) continue;

      // Drop one point per full hour (never more than needed)
      const current = driver.jobSatisfaction ?? DEFAULT_JOB_SATISFACTION;
      const newSatisfaction = Math.max(0, current - hoursPassed);

      driver.jobSatisfaction = newSatisfaction;
      // Move the timestamp forward by the exact number of hours we just applied
      driver.lastSatisfactionUpdate = last + hoursPassed * 3_600_000;

      if (newSatisfaction <= 0) {
        if (!driver.satisfactionZeroSince) {
          driver.satisfactionZeroSince = driver.lastSatisfactionUpdate;
        }

        // Always remove if grace has expired
        if (now - driver.satisfactionZeroSince >= SATISFACTION_ZERO_GRACE_MS) {
          left.push({ ...driver });
          this.hiredDrivers.splice(i, 1);
        }
      } else {
        driver.satisfactionZeroSince = null;
      }
    }

    this.nextJobEventTime = this.getEarliestJobEventTime();
    return left;
  }

  // ------------------------------------------------------------------
  // Mutations used by handlers
  // ------------------------------------------------------------------

  assignVehicleToFleet(vehicle) {
    if (this.fleet.length >= MAX_FLEET_SIZE) {
      throw new Error(`Fleet is full (maximum ${MAX_FLEET_SIZE} vehicles)`);
    }

    const copy = {
      ...vehicle,
      fleetId: `fleet_${Date.now()}_${Math.random().toString(36).slice(2)}`,
    };
    this.fleet.push(copy);
    this.nextJobEventTime = this.getEarliestJobEventTime();
    return copy;
  }

  removeVehiclesFromFleet(keysToRemove) {
    const removed = [];
    this.fleet = this.fleet.filter(v => {
      const key = `${v.name}|${v.power}|${v.health ?? 100}`;
      if (keysToRemove.has(key)) {
        delete v.assignedDriverId;
        delete v.assignedDriverName;
        delete v.status;
        delete v.jobEndTime;
        delete v.nextCustomerTime;
        delete v.jobDurationSeconds;
        delete v.contractEndTime;
        delete v.contractHours;
        removed.push(v);
        return false;
      }
      return true;
    });
    this.nextJobEventTime = this.getEarliestJobEventTime();
    return removed;
  }

  // Hires drivers from this player's scouted list. The request only says which
  // ones: the server's own copy is used, so drivers can't be invented or changed.
  hireDrivers(requested) {
    const now = Date.now();
    const available = [...this.scoutedDrivers];
    const chosen = requested.map(wanted => {
      const index = available.findIndex(d =>
        ['name', 'drivingSkill', 'salary', 'potential'].every(key => d[key] === wanted?.[key]));
      if (index === -1) throw new Error('Those drivers are no longer available. Scout again.');
      return available.splice(index, 1)[0];
    });
    const clean = chosen.map(d => ({
      ...d,
      driverId: `driver_${now}_${Math.random().toString(36).slice(2)}`,
      hireTime: now,
      jobSatisfaction: DEFAULT_JOB_SATISFACTION,
      lastSatisfactionUpdate: now,
      satisfactionZeroSince: null,
    }));
    this.hiredDrivers.push(...clean);
    this.scoutedDrivers = [];
    this.nextJobEventTime = this.getEarliestJobEventTime();
    return clean;
  }

  fireDrivers(driverIds) {
    const idSet = new Set(driverIds);
    for (const v of this.fleet) {
      if (v.assignedDriverId && idSet.has(v.assignedDriverId)) {
        delete v.assignedDriverId;
        delete v.assignedDriverName;
        delete v.status;
        delete v.jobEndTime;
        delete v.nextCustomerTime;
        delete v.jobDurationSeconds;
        delete v.contractEndTime;
        delete v.contractHours;
      }
    }
    this.hiredDrivers = this.hiredDrivers.filter(d => !idSet.has(d.driverId));
    this.nextJobEventTime = this.getEarliestJobEventTime();
  }

  /**
   * Assign + start fixed-length contract.
   * Returns { cost, driverName } so the Service can charge the player.
   */
  assignDriverToVehicle(fleetId, driverIdOrName, contractHours) {
    if (!CONTRACT_OPTIONS_HOURS.includes(contractHours)) {
      throw new Error('Invalid contract length');
    }

    const vehicle = this.fleet.find(v => v.fleetId === fleetId);
    if (!vehicle) throw new Error('Vehicle not in fleet');

    let driver;
    if (
      typeof driverIdOrName === 'string' &&
      driverIdOrName.startsWith('driver_')
    ) {
      driver = this.hiredDrivers.find(d => d.driverId === driverIdOrName);
    } else {
      driver = this.hiredDrivers.find(
        d => d.name === driverIdOrName || d.driverId === driverIdOrName
      );
    }
    if (!driver) throw new Error('Driver not found');

    const alreadyAssigned = this.fleet.some(
      v =>
        (v.assignedDriverId && v.assignedDriverId === driver.driverId) ||
        (v.assignedDriverName && v.assignedDriverName === driver.name)
    );
    if (alreadyAssigned) throw new Error('Driver is already on a contract');

    const now = Date.now();
    const cost = getContractCost(driver.salary, contractHours);

    vehicle.assignedDriverId = driver.driverId || null;
    vehicle.assignedDriverName = driver.name;
    vehicle.status = 'Finding customer';
    vehicle.contractHours = contractHours;
    vehicle.contractEndTime = now + contractHours * 3_600_000;
    delete vehicle.jobEndTime;
    delete vehicle.jobDurationSeconds;
    delete vehicle.nextCustomerTime;

    driver.jobSatisfaction = DEFAULT_JOB_SATISFACTION;
    driver.satisfactionZeroSince = null;
    driver.lastSatisfactionUpdate = now;

    const skill = driver.drivingSkill || 1;
    const baseCooldown = getBaseCooldown(skill);
    vehicle.nextCustomerTime = now + baseCooldown * 1000;

    this.nextJobEventTime = this.getEarliestJobEventTime();
    return { cost, driverName: driver.name };
  }

  unassignDriver(driverIdOrName) {
    let changed = false;
    for (const vehicle of this.fleet) {
      const matches =
        (vehicle.assignedDriverId &&
          vehicle.assignedDriverId === driverIdOrName) ||
        (vehicle.assignedDriverName &&
          vehicle.assignedDriverName === driverIdOrName);

      if (matches) {
        const driver = this.hiredDrivers.find(
          d =>
            d.driverId === driverIdOrName || d.name === driverIdOrName
        );
        if (driver) {
          driver.lastSatisfactionUpdate = Date.now();
        }

        delete vehicle.assignedDriverId;
        delete vehicle.assignedDriverName;
        delete vehicle.status;
        delete vehicle.jobEndTime;
        delete vehicle.nextCustomerTime;
        delete vehicle.jobDurationSeconds;
        delete vehicle.contractEndTime;
        delete vehicle.contractHours;
        changed = true;
        break;
      }
    }
    if (changed) {
      this.nextJobEventTime = this.getEarliestJobEventTime();
    }
  }

  // ------------------------------------------------------------------
  // Serialization
  // ------------------------------------------------------------------

  toFirestore() {
    return {
      displayName: this.displayName,
      fleet: this.fleet,
      hiredDrivers: this.hiredDrivers,
      scoutedDrivers: this.scoutedDrivers,
      nextJobEventTime: this.nextJobEventTime,
      updatedAt: Date.now(),
    };
  }
}

module.exports = { TaxiRuntime };