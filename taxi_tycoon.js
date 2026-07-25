const admin = require('firebase-admin');
const { logTransaction } = require('./utils');
const { generateRandomDriver } = require('./drivers.js');

// ==================== CONSTANTS ====================
const SALARY_INTERVAL_MS = 3600 * 1000;          // 1 hour
const PROCESS_CONCURRENCY = 15;
const BASE_JOB_COOLDOWN_SEC = 53;                // Math.max(10, 53 - skill)

// ==================== IN-MEMORY SCHEDULER STATE ====================
const salaryPending = new Map();   // email → nextTaxiSalaryTime
const jobPending    = new Map();   // email → nextTaxiJobEventTime

let salaryTimeout = null;
let jobTimeout    = null;
let isProcessingSalaries = false;
let isProcessingJobs     = false;
let schedulerDeps = null;          // { db, onlineSockets }

// ==================== PURE HELPERS ====================

function getEarliestSalaryTime(hiredDrivers) {
  if (!hiredDrivers || hiredDrivers.length === 0) return null;
  const times = hiredDrivers
    .map(d => d.nextSalaryPaymentTime)
    .filter(t => typeof t === 'number' && t > 0);
  return times.length > 0 ? Math.min(...times) : null;
}

function getEarliestJobEventTime(taxiFleet) {
  if (!taxiFleet || taxiFleet.length === 0) return null;
  const times = [];
  for (const v of taxiFleet) {
    if (!v.assignedDriverId && !v.assignedDriverName) continue;
    if (v.status === 'Job ongoing' && typeof v.jobEndTime === 'number' && v.jobEndTime > 0) {
      times.push(v.jobEndTime);
    } else if (typeof v.nextCustomerTime === 'number' && v.nextCustomerTime > 0) {
      times.push(v.nextCustomerTime);
    }
  }
  return times.length > 0 ? Math.min(...times) : null;
}

// ==================== SALARY SCHEDULER ====================

function scheduleNextSalary() {
  if (salaryTimeout) {
    clearTimeout(salaryTimeout);
    salaryTimeout = null;
  }
  if (isProcessingSalaries) return;

  let earliest = Infinity;
  let earliestEmail = null;
  for (const [email, time] of salaryPending) {
    if (time < earliest) {
      earliest = time;
      earliestEmail = email;
    }
  }
  if (!earliestEmail) return;

  const delay = Math.max(0, earliest - Date.now());
  salaryTimeout = setTimeout(() => {
    processDueSalaries().catch(err => {
      console.error('[TAXI SALARY SCHEDULER ERROR]', err);
      isProcessingSalaries = false;
      scheduleNextSalary();
    });
  }, delay);
}

function updatePlayerInSalaryScheduler(email, nextTime) {
  if (typeof nextTime === 'number' && nextTime > 0) {
    salaryPending.set(email, nextTime);
  } else {
    salaryPending.delete(email);
  }
  scheduleNextSalary();
}

async function processDueSalaries() {
  if (isProcessingSalaries) return;
  isProcessingSalaries = true;

  try {
    const now = Date.now();
    const dueEmails = [];
    for (const [email, time] of salaryPending) {
      if (time <= now) dueEmails.push(email);
    }
    if (dueEmails.length === 0) return;

    console.log(`[TAXI SALARY] Processing ${dueEmails.length} player(s)`);

    for (let i = 0; i < dueEmails.length; i += PROCESS_CONCURRENCY) {
      const batch = dueEmails.slice(i, i + PROCESS_CONCURRENCY);
      await Promise.all(batch.map(email => processPlayerSalaries(email, now)));
    }
  } finally {
    isProcessingSalaries = false;
    scheduleNextSalary();
  }
}

async function processPlayerSalaries(email, now) {
  if (!schedulerDeps) return;
  const { db, onlineSockets } = schedulerDeps;
  const docRef = db.collection('players').doc(email);

  try {
    const result = await db.runTransaction(async (transaction) => {
      const snap = await transaction.get(docRef);
      if (!snap.exists) return null;

      let p = snap.data();
      const hired = p.hiredDrivers || [];
      if (hired.length === 0) {
        transaction.update(docRef, {
          nextTaxiSalaryTime: null,
          hasActiveTaxiJobs: p.hasActiveTaxiJobs || false
        });
        return { nextSalaryTime: null, displayName: p.displayName, totalDeducted: 0 };
      }

      let totalDeducted = 0;
      const updatedDrivers = [];

      for (const driver of hired) {
        if (!driver.nextSalaryPaymentTime || !driver.salary) {
          updatedDrivers.push(driver);
          continue;
        }
        if (now >= driver.nextSalaryPaymentTime) {
          const salary = Math.round(driver.salary);
          totalDeducted += salary;
          driver.nextSalaryPaymentTime = now + SALARY_INTERVAL_MS;
          updatedDrivers.push(driver);
        } else {
          updatedDrivers.push(driver);
        }
      }

      const nextSalaryTime = getEarliestSalaryTime(updatedDrivers);
      const newBalance = (p.balance || 0) - totalDeducted;

      if (totalDeducted > 0) {
        transaction.update(docRef, {
          balance: admin.firestore.FieldValue.increment(-totalDeducted),
          hiredDrivers: updatedDrivers,
          nextTaxiSalaryTime: nextSalaryTime
        });

        const txRef = docRef.collection('transactions').doc();
        transaction.set(txRef, {
          amount: -totalDeducted,
          description: `Driver Salaries ($${totalDeducted})`,
          balanceAfter: newBalance,
          timestamp: admin.firestore.FieldValue.serverTimestamp()
        });
      } else {
        transaction.update(docRef, {
          hiredDrivers: updatedDrivers,
          nextTaxiSalaryTime: nextSalaryTime
        });
      }

      return {
        nextSalaryTime,
        displayName: p.displayName,
        totalDeducted,
        newBalance
      };
    });

    if (result) {
      updatePlayerInSalaryScheduler(email, result.nextSalaryTime);
    } else {
      salaryPending.delete(email);
    }

    // Live push
    if (result && result.totalDeducted > 0 && result.displayName && onlineSockets) {
      const socket = onlineSockets.get(result.displayName);
      if (socket) {
        const fresh = (await docRef.get()).data();
        socket.emit('update-stats', fresh);
        socket.emit('new-transaction', {
          amount: -result.totalDeducted,
          description: 'Driver Salaries',
          balanceAfter: fresh.balance
        });
      }
    }
  } catch (err) {
    console.error(`[TAXI SALARY ERROR] ${email}:`, err);
  }
}

// ==================== JOB SCHEDULER ====================

function scheduleNextJob() {
  if (jobTimeout) {
    clearTimeout(jobTimeout);
    jobTimeout = null;
  }
  if (isProcessingJobs) return;

  let earliest = Infinity;
  let earliestEmail = null;
  for (const [email, time] of jobPending) {
    if (time < earliest) {
      earliest = time;
      earliestEmail = email;
    }
  }
  if (!earliestEmail) return;

  const delay = Math.max(0, earliest - Date.now());
  jobTimeout = setTimeout(() => {
    processDueJobs().catch(err => {
      console.error('[TAXI JOB SCHEDULER ERROR]', err);
      isProcessingJobs = false;
      scheduleNextJob();
    });
  }, delay);
}

function updatePlayerInJobScheduler(email, nextTime) {
  if (typeof nextTime === 'number' && nextTime > 0) {
    jobPending.set(email, nextTime);
  } else {
    jobPending.delete(email);
  }
  scheduleNextJob();
}

async function processDueJobs() {
  if (isProcessingJobs) return;
  isProcessingJobs = true;

  try {
    const now = Date.now();
    const dueEmails = [];
    for (const [email, time] of jobPending) {
      if (time <= now) dueEmails.push(email);
    }
    if (dueEmails.length === 0) return;

    console.log(`[TAXI JOB] Processing ${dueEmails.length} player(s)`);

    for (let i = 0; i < dueEmails.length; i += PROCESS_CONCURRENCY) {
      const batch = dueEmails.slice(i, i + PROCESS_CONCURRENCY);
      await Promise.all(batch.map(email => processPlayerJobs(email, now)));
    }
  } finally {
    isProcessingJobs = false;
    scheduleNextJob();
  }
}

async function processPlayerJobs(email, now) {
  if (!schedulerDeps) return;
  const { db, onlineSockets } = schedulerDeps;
  const docRef = db.collection('players').doc(email);

  try {
    const result = await db.runTransaction(async (transaction) => {
      const snap = await transaction.get(docRef);
      if (!snap.exists) return null;

      let p = snap.data();
      const fleet = p.taxiFleet || [];
      const hired = p.hiredDrivers || [];
      if (fleet.length === 0) {
        transaction.update(docRef, {
          nextTaxiJobEventTime: null,
          hasActiveTaxiJobs: false
        });
        return { nextJobTime: null, displayName: p.displayName, payouts: [] };
      }

      let changed = false;
      const payouts = [];   // { amount, description }

      for (const vehicle of fleet) {
        if (!vehicle.assignedDriverId && !vehicle.assignedDriverName) continue;

        // Find driver (prefer driverId)
        let driver = hired.find(d => d.driverId === vehicle.assignedDriverId);
        if (!driver && vehicle.assignedDriverName) {
          driver = hired.find(d => d.name === vehicle.assignedDriverName);
        }
        if (!driver) continue;

        const skill = driver.drivingSkill || 1;
        const baseCooldown = Math.max(10, BASE_JOB_COOLDOWN_SEC - skill);

        if (vehicle.status === 'Finding customer' || !vehicle.status) {
          if (!vehicle.nextCustomerTime) {
            vehicle.nextCustomerTime = now + baseCooldown * 1000;
            changed = true;
          }
          if (now >= vehicle.nextCustomerTime) {
            vehicle.status = 'Job ongoing';
            // Job length is always a multiple of 10 seconds (120, 130, ..., 300)
            const jobSeconds = 120 + Math.floor(Math.random() * 19) * 10;
            vehicle.jobEndTime = now + jobSeconds * 1000;
            vehicle.jobDurationSeconds = jobSeconds;
            delete vehicle.nextCustomerTime;
            changed = true;
          }
        } else if (vehicle.status === 'Job ongoing' && vehicle.jobEndTime) {
          if (now >= vehicle.jobEndTime) {
            const seconds = vehicle.jobDurationSeconds || 180;
            const money = Math.round((seconds / 3) * ((skill / 100) + 1));

            payouts.push({
              amount: money,
              description: `Taxi Job Payout (${driver.name} on ${vehicle.name})`
            });

            // ==================== EXPERIENCE (job-only) ====================
            // 1 XP per 10 seconds of completed job time. Awarded only on success.
            const expGained = Math.floor(seconds / 10);
            if (!driver.vehicleExperience) driver.vehicleExperience = {};
            driver.vehicleExperience[vehicle.name] =
              (driver.vehicleExperience[vehicle.name] || 0) + expGained;
            // ==============================================================

            vehicle.status = 'Finding customer';
            vehicle.nextCustomerTime = now + baseCooldown * 1000;
            delete vehicle.jobEndTime;
            delete vehicle.jobDurationSeconds;
            changed = true;
          }
        }
      }

      const stillHasJobs = fleet.some(v => v.assignedDriverId || v.assignedDriverName);
      const nextJobTime = getEarliestJobEventTime(fleet);

      if (payouts.length > 0 || changed) {
        const totalPayout = payouts.reduce((s, p) => s + p.amount, 0);
        const newBalance = (p.balance || 0) + totalPayout;

        const updates = {
          taxiFleet: fleet,
          hiredDrivers: hired,
          hasActiveTaxiJobs: stillHasJobs,
          nextTaxiJobEventTime: nextJobTime
        };

        if (totalPayout > 0) {
          updates.balance = admin.firestore.FieldValue.increment(totalPayout);
        }

        transaction.update(docRef, updates);

        // Write each payout as its own transaction document
        for (const po of payouts) {
          const txRef = docRef.collection('transactions').doc();
          transaction.set(txRef, {
            amount: po.amount,
            description: po.description,
            balanceAfter: newBalance,
            timestamp: admin.firestore.FieldValue.serverTimestamp()
          });
        }

        return {
          nextJobTime,
          displayName: p.displayName,
          payouts,
          totalPayout,
          newBalance
        };
      } else {
        transaction.update(docRef, {
          nextTaxiJobEventTime: nextJobTime,
          hasActiveTaxiJobs: stillHasJobs
        });
        return {
          nextJobTime,
          displayName: p.displayName,
          payouts: [],
          totalPayout: 0
        };
      }
    });

    if (result) {
      updatePlayerInJobScheduler(email, result.nextJobTime);
    } else {
      jobPending.delete(email);
    }

    // Live push
    if (result && result.displayName && onlineSockets) {
      const socket = onlineSockets.get(result.displayName);
      if (socket) {
        const fresh = (await docRef.get()).data();
        socket.emit('update-stats', fresh);

        for (const po of result.payouts) {
          socket.emit('new-transaction', {
            amount: po.amount,
            description: po.description,
            balanceAfter: fresh.balance
          });
        }
      }
    }
  } catch (err) {
    console.error(`[TAXI JOB ERROR] ${email}:`, err);
  }
}

// ==================== STARTUP / REBUILD / CATCH-UP ====================

async function rebuildTaxiScheduler(db) {
  try {
    console.log('[TAXI] Rebuilding in-memory schedulers from active taxi players...');
    salaryPending.clear();
    jobPending.clear();

    const salarySnap = await db.collection('players')
      .where('hiredDrivers', '!=', null)
      .get();

    const jobSnap = await db.collection('players')
      .where('hasActiveTaxiJobs', '==', true)
      .get();

    const processed = new Set();
    let fixed = 0;
    let batch = db.batch();
    let batchCount = 0;

    const processDoc = async (doc) => {
      if (processed.has(doc.id)) return;
      processed.add(doc.id);

      const p = doc.data();
      const hired = p.hiredDrivers || [];
      const fleet = p.taxiFleet || [];

      const correctSalaryTime = getEarliestSalaryTime(hired);
      const correctJobTime = getEarliestJobEventTime(fleet);
      const stillHasJobs = fleet.some(v => v.assignedDriverId || v.assignedDriverName);

      if (correctSalaryTime) {
        salaryPending.set(doc.id, correctSalaryTime);
      }
      if (correctJobTime) {
        jobPending.set(doc.id, correctJobTime);
      }

      const needsFix =
        p.nextTaxiSalaryTime !== correctSalaryTime ||
        p.nextTaxiJobEventTime !== correctJobTime ||
        p.hasActiveTaxiJobs !== stillHasJobs;

      if (needsFix) {
        batch.update(doc.ref, {
          nextTaxiSalaryTime: correctSalaryTime || null,
          nextTaxiJobEventTime: correctJobTime || null,
          hasActiveTaxiJobs: stillHasJobs
        });
        fixed++;
        batchCount++;
        if (batchCount >= 400) {
          await batch.commit();
          batch = db.batch();
          batchCount = 0;
        }
      }
    };

    for (const doc of salarySnap.docs) await processDoc(doc);
    for (const doc of jobSnap.docs) await processDoc(doc);

    if (batchCount > 0) await batch.commit();

    console.log(`[TAXI] Schedulers rebuilt. Salaries: ${salaryPending.size}, Jobs: ${jobPending.size}. Fixed ${fixed} flag(s).`);
  } catch (e) {
    console.error('[TAXI] Rebuild error:', e);
  }
}

async function startTaxiScheduler(db, deps) {
  schedulerDeps = { ...deps, db };

  await rebuildTaxiScheduler(db);
  
  scheduleNextSalary();
  scheduleNextJob();
  console.log('[TAXI] Event-driven taxi scheduler started (salaries + jobs)');
}

async function processOverdueTaxiForPlayer(db, email, onlineSockets) {
  if (!email) return;

  if (!schedulerDeps) {
    schedulerDeps = { onlineSockets, db };
  } else {
    schedulerDeps.onlineSockets = onlineSockets;
  }

  const doc = await db.collection('players').doc(email).get();
  if (!doc.exists) return;

  const p = doc.data();
  const hired = p.hiredDrivers || [];
  const fleet = p.taxiFleet || [];

  const earliestSalary = getEarliestSalaryTime(hired);
  const earliestJob = getEarliestJobEventTime(fleet);
  const now = Date.now();

  updatePlayerInSalaryScheduler(email, earliestSalary);
  updatePlayerInJobScheduler(email, earliestJob);

  // Force immediate processing of anything overdue
  if (earliestSalary && earliestSalary <= now) {
    await processPlayerSalaries(email, now);
  }
  if (earliestJob && earliestJob <= now) {
    await processPlayerJobs(email, now);
  }
}

// ==================== HANDLERS ====================

async function handleAssignToFleet(db, socket, vehicle) {
  const email = socket.data.email;
  if (!email || !vehicle || !vehicle.name) {
    socket.emit('fleet-result', { success: false, message: 'Invalid vehicle' });
    return;
  }

  const docRef = db.collection('players').doc(email);
  const doc = await docRef.get();
  if (!doc.exists) return;

  let p = doc.data();

  const index = p.inventory.findIndex(v =>
    v.name === vehicle.name &&
    v.power === vehicle.power &&
    v.health === (vehicle.health || 100)
  );

  if (index === -1) {
    socket.emit('fleet-result', { success: false, message: 'Vehicle not found in inventory' });
    return;
  }

  const assignedVehicle = p.inventory.splice(index, 1)[0];
  assignedVehicle.fleetId = `fleet_${Date.now()}_${Math.random().toString(36).slice(2)}`;

  if (!p.taxiFleet) p.taxiFleet = [];
  p.taxiFleet.push(assignedVehicle);

  p.nextTaxiJobEventTime = getEarliestJobEventTime(p.taxiFleet);
  p.hasActiveTaxiJobs = p.taxiFleet.some(v => v.assignedDriverId || v.assignedDriverName);

  await docRef.set(p);

  updatePlayerInJobScheduler(email, p.nextTaxiJobEventTime);

  socket.emit('update-stats', p);
  socket.emit('fleet-result', {
    success: true,
    message: `${assignedVehicle.name} assigned to your taxi fleet!`
  });
}

async function handleRemoveFromFleet(db, socket, payload) {
  const email = socket.data.email;
  if (!email) {
    socket.emit('fleet-result', { success: false, message: 'Not logged in' });
    return;
  }

  let vehiclesToRemove = payload?.vehicles || payload;
  let items = Array.isArray(vehiclesToRemove) ? vehiclesToRemove : [vehiclesToRemove];
  if (items.length === 0) {
    socket.emit('fleet-result', { success: false, message: 'No vehicles selected' });
    return;
  }

  const docRef = db.collection('players').doc(email);
  const doc = await docRef.get();
  if (!doc.exists) return;

  let p = doc.data();
  if (!p.taxiFleet) p.taxiFleet = [];
  if (!p.inventory) p.inventory = [];
  if (!p.hiredDrivers) p.hiredDrivers = [];

  const removedVehicles = [];
  const toRemoveKeys = new Set();
  items.forEach(item => {
    const key = `${item.name}|${item.power}|${item.health ?? 100}`;
    toRemoveKeys.add(key);
  });

  p.taxiFleet = p.taxiFleet.filter(v => {
    const vHealth = v.health ?? 100;
    const key = `${v.name}|${v.power}|${vHealth}`;
    if (toRemoveKeys.has(key)) {
      // Clear any active job state
      delete v.assignedDriverId;
      delete v.assignedDriverName;
      delete v.status;
      delete v.jobEndTime;
      delete v.nextCustomerTime;
      delete v.jobDurationSeconds;
      removedVehicles.push(v);
      return false;
    }
    return true;
  });

  if (removedVehicles.length > 0) {
    p.inventory = [...p.inventory, ...removedVehicles];
    p.hasActiveTaxiJobs = p.taxiFleet.some(v => v.assignedDriverId || v.assignedDriverName);
    p.nextTaxiJobEventTime = getEarliestJobEventTime(p.taxiFleet);

    await docRef.set(p);

    updatePlayerInJobScheduler(email, p.nextTaxiJobEventTime);

    socket.emit('update-stats', p);
    socket.emit('fleet-result', {
      success: true,
      message: `${removedVehicles.length} vehicle(s) moved back to inventory`
    });
  } else {
    socket.emit('fleet-result', { success: false, message: 'No matching vehicles found to remove' });
  }
}

async function handleScoutDrivers(db, socket, count) {
  const email = socket.data.email;
  if (!email || typeof count !== 'number' || count < 1) return;

  const docRef = db.collection('players').doc(email);
  const doc = await docRef.get();
  if (!doc.exists) return;

  let p = doc.data();

  // ==================== HR RESEARCH LOGIC ====================
  let minDrivingSkill = 1;
  let maxDrivingSkill = 32;

  const now = Date.now();

  if (p.completedCourses) {
    const hasBasic = p.completedCourses.some(c =>
      c.id === "hr-research" && c.completionTime <= now
    );
    const hasAdvanced = p.completedCourses.some(c =>
      c.id === "hr-research-advanced" && c.completionTime <= now
    );
    const hasExceptional = p.completedCourses.some(c =>
      c.id === "hr-research-exceptional" && c.completionTime <= now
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
  // ===========================================================

  const totalCost = count * 20;

  if ((p.balance || 0) < totalCost) {
    socket.emit('fleet-result', { success: false, message: 'Not enough money to scout drivers.' });
    return;
  }

  const newDrivers = [];
  for (let i = 0; i < count; i++) {
    newDrivers.push(generateRandomDriver(p.location, minDrivingSkill, maxDrivingSkill));
  }

  await logTransaction(socket, -totalCost, `Scouted ${count} Driver${count > 1 ? 's' : ''}`, p, docRef);
  p.balance -= totalCost;

  if (!p.scoutedDrivers) p.scoutedDrivers = [];
  p.scoutedDrivers = [...p.scoutedDrivers, ...newDrivers];

  await docRef.set(p);
  socket.emit('update-stats', p);

  socket.emit('fleet-result', {
    success: true,
    message: `Successfully scouted ${count} driver${count > 1 ? 's' : ''}!`
  });
}

async function handleClearScoutedDrivers(db, socket) {
  const email = socket.data.email;
  if (!email) return;

  const docRef = db.collection('players').doc(email);
  const doc = await docRef.get();
  if (!doc.exists) return;

  let p = doc.data();
  p.scoutedDrivers = [];

  await docRef.set(p);
  socket.emit('update-stats', p);
  console.log(`[HR] Cleared scoutedDrivers for ${email}`);
}

async function handleAssignDriverToVehicle(db, socket, data) {
  const email = socket.data.email;
  if (!email || !data.vehicle) {
    socket.emit('fleet-result', { success: false, message: 'Missing vehicle data' });
    return;
  }

  const docRef = db.collection('players').doc(email);

  try {
    await db.runTransaction(async (transaction) => {
      const doc = await transaction.get(docRef);
      if (!doc.exists) throw new Error('Player not found');

      let p = doc.data();
      if (!p.hiredDrivers || !p.taxiFleet) throw new Error('No fleet or drivers');

      const fleetId = data.vehicle.fleetId;
      const vehicleIndex = p.taxiFleet.findIndex(v => v.fleetId === fleetId);
      if (vehicleIndex === -1) throw new Error('Vehicle not in fleet');

      // Find driver (prefer driverId)
      let driver;
      if (data.driverId) {
        driver = p.hiredDrivers.find(d => d.driverId === data.driverId);
      } else if (data.driverName) {
        driver = p.hiredDrivers.find(d => d.name === data.driverName);
      }
      if (!driver) throw new Error('Driver not found');

      const vehicle = p.taxiFleet[vehicleIndex];

      // Assign
      vehicle.assignedDriverId = driver.driverId || null;
      vehicle.assignedDriverName = driver.name;
      vehicle.status = 'Finding customer';

      const skill = driver.drivingSkill || 1;
      const baseCooldown = Math.max(10, BASE_JOB_COOLDOWN_SEC - skill);
      vehicle.nextCustomerTime = Date.now() + baseCooldown * 1000;
      delete vehicle.jobEndTime;
      delete vehicle.jobDurationSeconds;

      p.hasActiveTaxiJobs = true;
      p.nextTaxiJobEventTime = getEarliestJobEventTime(p.taxiFleet);

      transaction.set(docRef, p);
    });

    // After successful commit
    const freshDoc = await docRef.get();
    const freshData = freshDoc.data();

    updatePlayerInJobScheduler(email, freshData.nextTaxiJobEventTime);

    socket.emit('update-stats', freshData);
    socket.emit('fleet-result', {
      success: true,
      message: `${data.driverName || 'Driver'} assigned successfully!`
    });
  } catch (err) {
    console.error('[ASSIGN ERROR]', err);
    socket.emit('fleet-result', { success: false, message: err.message || 'Failed to assign driver' });
  }
}

async function handleUnassignDriverFromVehicle(db, socket, data) {
  const email = socket.data.email;
  if (!email || (!data.driverId && !data.driverName)) return;

  const docRef = db.collection('players').doc(email);
  const doc = await docRef.get();
  if (!doc.exists) return;

  let p = doc.data();
  if (!p.taxiFleet) return;
  if (!p.hiredDrivers) p.hiredDrivers = [];

  let updated = false;

  for (let i = 0; i < p.taxiFleet.length; i++) {
    const vehicle = p.taxiFleet[i];

    const matches = (data.driverId && vehicle.assignedDriverId === data.driverId) ||
                    (data.driverName && vehicle.assignedDriverName === data.driverName);

    if (matches) {
      // Clear assignment and any active job. No XP is awarded for incomplete jobs.
      delete vehicle.assignedDriverId;
      delete vehicle.assignedDriverName;
      delete vehicle.status;
      delete vehicle.jobEndTime;
      delete vehicle.nextCustomerTime;
      delete vehicle.jobDurationSeconds;

      updated = true;
      break;
    }
  }

  if (updated) {
    p.hasActiveTaxiJobs = p.taxiFleet.some(v => v.assignedDriverId || v.assignedDriverName);
    p.nextTaxiJobEventTime = getEarliestJobEventTime(p.taxiFleet);

    await docRef.set(p);

    updatePlayerInJobScheduler(email, p.nextTaxiJobEventTime);

    socket.emit('update-stats', p);
    socket.emit('fleet-result', {
      success: true,
      message: `Driver unassigned from vehicle.`
    });
  }
}

async function handleFireDrivers(db, socket, payload) {
  const email = socket.data.email;
  if (!email) return;

  let driversToFire = payload;
  if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
    driversToFire = payload.drivers || payload;
  }
  if (!Array.isArray(driversToFire) || driversToFire.length === 0) return;

  const docRef = db.collection('players').doc(email);
  const doc = await docRef.get();
  if (!doc.exists) return;

  let p = doc.data();
  if (!p.hiredDrivers) p.hiredDrivers = [];
  if (!p.taxiFleet) p.taxiFleet = [];

  const driverIdsToFire = new Set(driversToFire.map(d => d.driverId));

  // Clear any vehicles these drivers were assigned to (no XP for incomplete jobs)
  for (const vehicle of p.taxiFleet) {
    if (vehicle.assignedDriverId && driverIdsToFire.has(vehicle.assignedDriverId)) {
      delete vehicle.assignedDriverId;
      delete vehicle.assignedDriverName;
      delete vehicle.status;
      delete vehicle.jobEndTime;
      delete vehicle.nextCustomerTime;
      delete vehicle.jobDurationSeconds;
    }
  }

  p.hiredDrivers = p.hiredDrivers.filter(d => !driverIdsToFire.has(d.driverId));

  p.hasActiveTaxiJobs = p.taxiFleet.some(v => v.assignedDriverId || v.assignedDriverName);
  p.nextTaxiSalaryTime = getEarliestSalaryTime(p.hiredDrivers);
  p.nextTaxiJobEventTime = getEarliestJobEventTime(p.taxiFleet);

  await docRef.set(p);

  updatePlayerInSalaryScheduler(email, p.nextTaxiSalaryTime);
  updatePlayerInJobScheduler(email, p.nextTaxiJobEventTime);

  socket.emit('update-stats', p);
  socket.emit('fleet-result', {
    success: true,
    message: `Fired ${driversToFire.length} driver${driversToFire.length > 1 ? 's' : ''}!`
  });
}

async function handleHireDrivers(db, socket, payload) {
  const email = socket.data.email;
  if (!email) return;

  let driversToHire = payload;
  if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
    driversToHire = payload.drivers || payload;
  }
  if (!Array.isArray(driversToHire) || driversToHire.length === 0) return;

  const docRef = db.collection('players').doc(email);
  const doc = await docRef.get();
  if (!doc.exists) return;

  let p = doc.data();
  if (!p.hiredDrivers) p.hiredDrivers = [];
  if (!p.scoutedDrivers) p.scoutedDrivers = [];

  const now = Date.now();
  const cleanDrivers = driversToHire.map(d => ({
    ...d,
    driverId: `driver_${Date.now()}_${Math.random().toString(36).slice(2)}`,
    hireTime: now,
    nextSalaryPaymentTime: now + SALARY_INTERVAL_MS
  }));

  p.hiredDrivers = [...p.hiredDrivers, ...cleanDrivers];
  p.scoutedDrivers = [];
  p.nextTaxiSalaryTime = getEarliestSalaryTime(p.hiredDrivers);

  await docRef.set(p);

  updatePlayerInSalaryScheduler(email, p.nextTaxiSalaryTime);

  socket.emit('update-stats', p);
  socket.emit('fleet-result', {
    success: true,
    message: `Hired ${cleanDrivers.length} driver${cleanDrivers.length > 1 ? 's' : ''}!`
  });
}

function registerTaxiHandlers(socket, { db }) {
  socket.on('assign-to-fleet', async (vehicle) => { await handleAssignToFleet(db, socket, vehicle); });
  socket.on('remove-from-fleet', async (payload) => { await handleRemoveFromFleet(db, socket, payload); });
  socket.on('scout-drivers', async (count) => { await handleScoutDrivers(db, socket, count); });
  socket.on('clear-scouted-drivers', async () => { await handleClearScoutedDrivers(db, socket); });
  socket.on('assign-driver-to-vehicle', async (data) => { await handleAssignDriverToVehicle(db, socket, data); });
  socket.on('unassign-driver-from-vehicle', async (data) => { await handleUnassignDriverFromVehicle(db, socket, data); });
  socket.on('hire-drivers', async (payload) => { await handleHireDrivers(db, socket, payload); });
  socket.on('fire-drivers', async (payload) => { await handleFireDrivers(db, socket, payload); });
}

module.exports = {
  startTaxiScheduler,
  rebuildTaxiScheduler,
  processOverdueTaxiForPlayer,
  handleAssignToFleet,
  handleRemoveFromFleet,
  handleScoutDrivers,
  handleClearScoutedDrivers,
  handleAssignDriverToVehicle,
  handleUnassignDriverFromVehicle,
  handleHireDrivers,
  handleFireDrivers,
  registerTaxiHandlers,
};