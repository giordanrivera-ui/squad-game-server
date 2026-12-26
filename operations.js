const admin = require('firebase-admin');
const { logTransaction, cleanupExpiredCrimeFreeze, clearCrimeFreezeForPlayer, prepareForClient, checkRankTable, rowForRank, getRankTableForClient } = require('./utils');
const { markPlayerAsDead } = require('./combat.js');
const { weaponTemplates } = require('./weapons.js');
const { getPrisonChance, getSentenceForRank } = require('./operations_prison_chance');
const { calculateBulletSteal } = require('./operations_bullets');
const { handleBrokenBone } = require('./operations_broken_bones');
const { applySuccessLoot } = require('./operations_success_loot');
const { DECISION_MS, MOTORBIKE, decisionFor, isLowRank, createPendingDecision, createMotorbikeDecision, startGuardDecision, recoverGuardDecision } = require('./guard_decision');
const { DEFAULT_ENHANCED_STAMINA_SECONDS } = require('./hospital_constants');
const { wearArmor, destroyedArmorText } = require('./armor_health');

const lowLevelOps = ["Mug a passerby", "Loot a grocery store", "Rob a bank", "Loot weapons store"];
const midLevelOps = ["Attack military barracks", "Storm a laboratory", "Attack central issue facility"];
const highLevelOps = ["Strike an armory", "Raid a vehicle depot", "Assault an aircraft hangar", "Invade country"];

// ==================== ROB A BANK PAYOUT PER RANK ====================
// money = base + random 0..(spread - 1). Rank XP boundaries live in
// RANK_THRESHOLDS (utils.js); this table only says what each rank gets.
const BANK_PAYOUT = checkRankTable({
  'Beggar':               { spread: 71, base: 40 },
  'Thug':                 { spread: 71, base: 45 },
  'Recruit':              { spread: 81, base: 60 },
  'Private':              { spread: 91, base: 70 },
  'Private First Class':  { spread: 101, base: 80 },
  'Corporal':             { spread: 111, base: 90 },
  'Sergeant':             { spread: 121, base: 120 },
  'Sergeant First Class': { spread: 111, base: 150 },
  'Warrant Officer':      { spread: 121, base: 180 },
  'First Lieutenant':     { spread: 141, base: 200 },
  'Captain':              { spread: 121, base: 240 },
  'Major':                { spread: 126, base: 275 },
  'Lieutenant Colonel':   { spread: 156, base: 320 },
  'Colonel':              { spread: 241, base: 360 },
  'General':              { spread: 251, base: 450 },
  'General of the Army':  { spread: 281, base: 500 },
  'Supreme Commander':    { spread: 401, base: 600 },
}, 'BANK_PAYOUT');
// Experience for a successful Rob a bank (the same for every rank).
const BANK_EXP = 20;
// Added to every Rob a bank payout (cash and exp) once this course is completed.
const BANK_COURSE_BONUS = { course: 'exceptional-street-tactics', amount: 8, exp: 5 };

// ==================== CASH AND EXP PER OPERATION ====================
// Cash for a successful op: a random amount from min to max (both included).
// exp: the experience for a successful op (always this exact amount).
// A row with a course replaces the rows above it once that course is completed.
// The app gets these numbers when a player connects, so the bars on the
// operations screen always match them. Rob a bank uses BANK_PAYOUT and BANK_EXP.
const OP_CASH = {
  "Mug a passerby": [
    { min: 10, max: 100, exp: 10 },
    { course: 'street-tactics', min: 20, max: 112, exp: 14 },
    { course: 'advanced-street-tactics', min: 28, max: 124, exp: 18 },
    { course: 'exceptional-street-tactics', min: 36, max: 136, exp: 22 },
  ],
  "Loot a grocery store": [
    { min: 30, max: 100, exp: 12 },
    { course: 'advanced-street-tactics', min: 40, max: 110, exp: 16 },
    { course: 'exceptional-street-tactics', min: 48, max: 120, exp: 20 },
  ],
  "Loot weapons store": [
    { min: 10, max: 50, exp: 10 },
    { course: 'exceptional-street-tactics', min: 15, max: 55, exp: 13 },
  ],
  "Attack military barracks":       [{ min: 50, max: 180, exp: 22 }],
  "Storm a laboratory":             [{ min: 60, max: 160, exp: 25 }],
  "Attack central issue facility":  [{ min: 80, max: 200, exp: 30 }],
  "Strike an armory":               [{ min: 350, max: 650, exp: 40 }],
  "Raid a vehicle depot":           [{ min: 500, max: 850, exp: 44 }],
  "Assault an aircraft hangar":     [{ min: 700, max: 1000, exp: 50 }],
  "Invade country":                 [{ min: 900, max: 1400, exp: 65 }],
};

// ==================== DAMAGE PER OPERATION ====================
// Health lost in a successful op: a random amount from min to max (both
// included), minus the defense of the player's gear. Also sent to the app.
const OP_DAMAGE = {
  "Mug a passerby":                { min: 5, max: 30 },
  "Loot a grocery store":          { min: 15, max: 35 },
  "Rob a bank":                    { min: 15, max: 55 },
  "Loot weapons store":            { min: 20, max: 60 },
  "Attack military barracks":      { min: 25, max: 62 },
  "Storm a laboratory":            { min: 20, max: 52 },
  "Attack central issue facility": { min: 24, max: 68 },
  "Strike an armory":              { min: 33, max: 68 },
  "Raid a vehicle depot":          { min: 40, max: 65 },
  "Assault an aircraft hangar":    { min: 45, max: 75 },
  "Invade country":                { min: 50, max: 85 },
};

function rollDamage(operation) {
  const { min, max } = OP_DAMAGE[operation];
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function hasCompletedCourse(p, courseId, now = Date.now()) {
  return (p.completedCourses || []).some(c => c.id === courseId && (c.completionTime ?? 0) <= now);
}

// What this player gets from a successful op: cash from min to max, and exp.
function getOpReward(p, operation, exp, now = Date.now()) {
  if (operation === "Rob a bank") {
    const { spread, base } = rowForRank(exp, BANK_PAYOUT);
    const bonus = hasCompletedCourse(p, BANK_COURSE_BONUS.course, now) ? BANK_COURSE_BONUS : { amount: 0, exp: 0 };
    return { min: base + bonus.amount, max: base + spread - 1 + bonus.amount, exp: BANK_EXP + bonus.exp };
  }
  const { min, max, exp: expReward } = OP_CASH[operation].filter(r => !r.course || hasCompletedCourse(p, r.course, now)).pop();
  return { min, max, exp: expReward };
}

function rollCash(p, operation, exp, now) {
  const { min, max } = getOpReward(p, operation, exp, now);
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

// The reward tables in a form the app can use. The last row the player qualifies
// for counts (by minExp or course); a bonus is added once its course is completed.
function getOpCashForClient() {
  const table = {};
  for (const [operation, rows] of Object.entries(OP_CASH)) table[operation] = { rows };
  table["Rob a bank"] = {
    rows: getRankTableForClient().map(({ title, minExp }) => {
      const { spread, base } = BANK_PAYOUT[title];
      return { minExp, min: base, max: base + spread - 1, exp: BANK_EXP };
    }),
    bonus: BANK_COURSE_BONUS,
  };
  for (const operation of Object.keys(table)) table[operation].damage = OP_DAMAGE[operation];
  return table;
}

const validOperations = new Set([
  ...lowLevelOps,
  ...midLevelOps,
  ...highLevelOps
]);

// ==================== CONSTANTS ====================
const JUSTICE_WINDOW_MS = 6000;      // Time witness has to decide take/return
const CRIME_FREEZE_MS = 17000;       // How long criminal's loot is frozen
const ALERT_COOLDOWN_MS = 10000;     // Cooldown before same witness can be alerted again
const WITNESS_TRIGGER_PROB = 0.95;   // 95% chance a successful low-level crime triggers justice system

// ==================== PRISON SENTENCE ====================
const DEFAULT_PRISON_MS = 60000;     // 60 seconds for most ops
// Lower ranks get 10 seconds less (see getSentenceForRank).
const PRISON_MS_BY_OPERATION = {     // ops with their own sentence (1000 = 1 second)
  "Mug a passerby": 48000,
  "Loot a grocery store": 48000,
  "Attack central issue facility": 70000,
  "Strike an armory": 82000,
  "Raid a vehicle depot": 95000,
  "Assault an aircraft hangar": 115000,
};
function getPrisonSentenceMs(operation, exp) {
  return getSentenceForRank(PRISON_MS_BY_OPERATION[operation] ?? DEFAULT_PRISON_MS, exp);
}

// guardGun: set when a guard catches the player. The guard's gun then replaces the
// usual weapon drop, and the reward text is written once the player has chosen.
// foundMotorbike: set when the player notices a motorbike. Loot, bullets, damage and
// broken bones are then all worked out once the player has chosen.
function resolveOperation(p, operation, level, exp, guardGun = null, foundMotorbike = false) {

  if (!p || typeof p !== 'object') {
    return { money: 0, rawDamage: 0, expGain: 0, message: "Error calculating outcome", isCaught: true };
  }

  let money = 0;
  let rawDamage = 0;
  let expGain = 0;
  let message = "";
  let stolenWeapon = null;
  let epinephrine = null;
  let thanksToMarksmanship = null;
  let bpc157 = null;
  let bulletsStolen = 0;
  let shouldDie = false;
  let oldDisplayName = null;
  let oldBalance = p.balance || 0;
  let boneCooldownTime = Date.now();
  let actualDamage = 0;
  let totalDefense = 0;

  const now = Date.now();

  // OPERATION REWARD CALCULATION =====================================================

  if (operation === "Mug a passerby") {
    money = rollCash(p, operation, exp, now);
    rawDamage = rollDamage(operation);
    message = `You mugged a passerby and got $${money}!`;

  } else if (operation === "Loot a grocery store") {
    money = rollCash(p, operation, exp, now);
    rawDamage = rollDamage(operation);
    message = `You looted the grocery store and stole $${money}!`;

  } else if (operation === "Rob a bank") {
    rawDamage = rollDamage(operation);
    money = rollCash(p, operation, exp, now);
    message = `You robbed the bank and escaped with $${money}!`;

  } else if (operation === "Loot weapons store") {
    money = rollCash(p, operation, exp, now);
    rawDamage = rollDamage(operation);
    message = `You looted the weapons store and stole $${money}!`;

  } else if (operation === "Attack military barracks") {
    money = rollCash(p, operation, exp, now);
    rawDamage = rollDamage(operation);
    message = `You attacked the military barracks and got $${money}!`;

  } else if (operation === "Storm a laboratory") {
    money = rollCash(p, operation, exp, now);
    rawDamage = rollDamage(operation);
    message = `You stormed a laboratory and got $${money}!`;

  } else if (operation === "Strike an armory") {
    money = rollCash(p, operation, exp, now);
    rawDamage = rollDamage(operation);
    message = `You struck an armory and got $${money}!`;

  } else if (operation === "Attack central issue facility") {
    money = rollCash(p, operation, exp, now);
    rawDamage = rollDamage(operation);
    message = `You attacked the central issue facility and got $${money}!`;

  } else if (operation === "Raid a vehicle depot") {
    money = rollCash(p, operation, exp, now);
    rawDamage = rollDamage(operation);
    message = `You raided a vehicle depot and got $${money}!`;

  } else if (operation === "Assault an aircraft hangar") {
    money = rollCash(p, operation, exp, now);
    rawDamage = rollDamage(operation);
    message = `You assaulted an aircraft hangar and got $${money}!`;

  } else if (operation === "Invade country") {
    money = rollCash(p, operation, exp, now);
    rawDamage = rollDamage(operation);
    message = `You invaded a country and escaped with $${money}!`;
  }
  expGain = getOpReward(p, operation, exp, now).exp;

  // PRISON CHANCE =====================================================
  const prisonChance = getPrisonChance(level, exp, p.overallPower || 0, p.stealth || 0, p.footwear?.name || null);
  const isCaught = Math.random() < prisonChance;

  // Calculate defense and actual damage ONLY ONCE for the whole operation
  totalDefense =
    (p.headwear?.defense || 0) +
    (p.armor?.defense || 0) +
    (p.footwear?.defense || 0);

  if (isCaught) {
    actualDamage = rawDamage;
    message = `You were caught! You have been sent to prison for ${getPrisonSentenceMs(operation, exp) / 1000} seconds.`;
  } else if (foundMotorbike) {
    actualDamage = Math.max(0, rawDamage - totalDefense);
    message = "";
    // A bone that was already broken still slows the player down (never breaks a new one)
    if (p.hasBrokenBone) {
      const boneResult = handleBrokenBone(p, level, message);
      message = boneResult.message;
      boneCooldownTime = boneResult.normalCooldownStartTime;
    }
  } else {
    actualDamage = Math.max(0, rawDamage - totalDefense);

    // Weapons and epinephrine stealing
    if (guardGun) {
      message = "";
    } else {
      const lootResult = applySuccessLoot(p, operation, exp, message);
      message = lootResult.message;
      stolenWeapon = lootResult.stolenWeapon;
      epinephrine = lootResult.epinephrine;
      thanksToMarksmanship = lootResult.thanksToMarksmanship;
      bpc157 = lootResult.bpc157;
    }

    // Bullet Stealing
    const bulletResult = calculateBulletSteal(level, message);
    message = bulletResult.message;
    bulletsStolen = bulletResult.bulletsStolen;

    // Broken Bone
    const boneResult = handleBrokenBone(p, level, message);
    message = boneResult.message;
    boneCooldownTime = boneResult.normalCooldownStartTime;

    // Death Check
    if (p.health - actualDamage <= 0) {
      shouldDie = true;
      if (guardGun) message = `You attacked the military barracks and got $${money}!` + message;
      oldDisplayName = p.displayName;
    }
  }

  return {
    money,
    rawDamage,
    expGain,
    message,
    isCaught,
    stolenWeapon,
    epinephrine,
    thanksToMarksmanship,
    bpc157,
    bulletsStolen,
    shouldDie,
    oldDisplayName,
    oldBalance,
    boneCooldownTime,
    actualDamage,
    totalDefense
  };
}

// isCaught makes the app show the message as a refusal, not as a reward.
function sendDeadRefusal(socket, operation) {
  socket.emit('operation-result', {
    operation,
    isCaught: true,
    message: 'You are dead and cannot perform operations.',
    prisonEndTime: 0
  });
}

async function handleExecuteOperation(db, socket, data, deps) {
  const { 
    io, 
    imprisonedPlayers, 
    addExperienceAndGrantPoints, 
    removeFromOnlineList, 
    onlinePlayers, 
    onlineSockets, 
    crimeAlertCooldowns,
    crimeWitnessOpportunities
  } = deps;

  const email = socket.data.email;

  if (!crimeWitnessOpportunities) {
    console.warn('[OPERATIONS] WARNING: crimeWitnessOpportunities was not passed to handleExecuteOperation.');
    console.warn('[OPERATIONS] The Justice / Deliver Justice system will be DISABLED for this operation.');
  }

  if (!email || typeof data?.operation !== 'string') {
    socket.emit('error', { message: 'Invalid request.' });
    return;
  }

  if (!validOperations.has(data.operation)) {
    console.warn(`[SERVER] Invalid operation attempted: ${data.operation} by ${email}`);
    socket.emit('error', { message: 'Invalid operation.' });
    return;
  }

  const docRef = db.collection('players').doc(email);

  try {
    // STEP A: Fast initial checks (outside transaction) ============================================
    const initialSnap = await docRef.get();
    if (!initialSnap.exists) {
      socket.emit('error', { message: 'Player not found' });
      return;
    }

    let initialP = initialSnap.data();
    const operation = data.operation;
    const displayName = initialP.displayName || socket.data.displayName;

    // === Dead Check (Fast Path) ===
    if (initialP.dead) {
      sendDeadRefusal(socket, operation);
      return;
    }

    // === Prison Check (Fast Path) ===
    if (initialP.prisonEndTime && Date.now() < initialP.prisonEndTime) {
      socket.emit('operation-result', {
        operation,
        isCaught: true,
        message: "You are currently in prison and cannot perform operations.",
        prisonEndTime: initialP.prisonEndTime
      });
      return;
    }

    // Calculate level and cooldown
    const skill = initialP.skill || 0;
    let reductionMs = Math.floor(skill * 500);
    if (initialP.enhancedStaminaEndTime && Date.now() < initialP.enhancedStaminaEndTime) {
      // Boosts bought before this was saved on the player count as the default
      reductionMs += (initialP.enhancedStaminaSeconds ?? DEFAULT_ENHANCED_STAMINA_SECONDS) * 1000;
    }

    let cooldownTime = 60000 - reductionMs;
    let lastOpTime = initialP.lastLowLevelOp || 0;
    let level = "low";

    if (midLevelOps.includes(operation)) {
      cooldownTime = 72000 - reductionMs;
      lastOpTime = initialP.lastMidLevelOp || 0;
      level = "mid";
    } else if (highLevelOps.includes(operation)) {
      cooldownTime = 80000 - reductionMs;
      lastOpTime = initialP.lastHighLevelOp || 0;
      level = "high";
    }
    cooldownTime = Math.max(cooldownTime, 30000);

    if (Date.now() - lastOpTime < cooldownTime) {
      return; // Silent cooldown
    }

    // ==================== PRE-COMPUTE WITNESS / FREEZE DECISION (OUTSIDE TX - STABLE ACROSS RETRIES) ====================
    // We decide the target ONCE before entering the transaction.
    // This avoids:
    //   - Non-deterministic witness selection on Firestore retry
    //   - Side effects (cooldown deletion) inside retryable code
    //   - Closure variable leakage bugs
    // The actual freeze amount is still determined inside the tx (after resolveOperation knows the money).
    let freezeTargetName = null;
    let freezeTargetSocket = null;
    let crimeTextForAlert = "";

    const isLowLevelCrime = lowLevelOps.includes(operation) && 
                           (operation === "Mug a passerby" || operation === "Loot a grocery store");

    if (isLowLevelCrime && Math.random() < WITNESS_TRIGGER_PROB) {
      const nowPre = Date.now();
      const eligiblePlayers = [];

            for (const name of onlinePlayers || []) {
        if (name === displayName) continue;
        const cooldownEnd = crimeAlertCooldowns.get(name);

        if (!cooldownEnd || cooldownEnd <= nowPre) {
          // === CLEANUP: Remove expired cooldowns from memory ===
          if (cooldownEnd) {
            crimeAlertCooldowns.delete(name);
          }
          eligiblePlayers.push(name);
        }
      }

      if (eligiblePlayers.length > 0) {
        const randomIndex = Math.floor(Math.random() * eligiblePlayers.length);
        const chosenName = eligiblePlayers[randomIndex];
        const chosenSocket = onlineSockets.get(chosenName);

        if (chosenSocket) {
          freezeTargetName = chosenName;
          freezeTargetSocket = chosenSocket;
          crimeTextForAlert = operation === "Mug a passerby"
            ? `${displayName} mugged a passerby`
            : `${displayName} looted a grocery store`;
        }
      }
    }

    const guardDeps = { io, onlineSockets, removeFromOnlineList };

    // A guard decision left over from a server restart is settled first
    await recoverGuardDecision(db, socket, email, initialP, guardDeps);

    // ==================== DECISION ROLL (OUTSIDE TX - STABLE ACROSS RETRIES) ====================
    // Chance (0-1) that a successful mid/high op requires a decision before the reward is shown
    const decisionRolled = (level === 'mid' || level === 'high')
      && Math.random() < 0.3;

    // Server-authoritative decision prompt (currently only for Attack military barracks)
    let decisionPrompt = null;
    let guardGun = null;   // set = the player picks Fight or Run (see guard_decision.js)
    let foundMotorbike = false;   // true = the player picks Search or Steal (same file)
    const lowRank = isLowRank(initialP.experience);   // below Corporal
    if (decisionRolled && operation === "Attack military barracks") {
      // Running totals: each chance is the gap from the number before it.
      // The motorbike takes whatever is left up to 1.
      const [mossbergTotal, remingtonTotal, ump5Total] = lowRank
        ? [0.33, 0.66, 0.82]    // Mossberg 33%, Remington 33%, UMP5 16%, motorbike 18%
        : [0.30, 0.60, 0.82];   // Mossberg 30%, Remington 30%, UMP5 22%, motorbike 18%
      const roll = Math.random();
      if (roll < mossbergTotal) {
        guardGun = 'Mossberg 590 Shotgun';
        decisionPrompt = "An armed guard catches you trying to find a weapon to steal, he is equipped with a Mossberg 590 Shotgun";
      } else if (roll < remingtonTotal) {
        guardGun = 'Remington R1 Enhanced';
        decisionPrompt = "An armed guard catches you trying to find a weapon to steal, he is equipped with a Remington R1 Enhanced";
      } else if (roll < ump5Total) {
        guardGun = 'H&K UMP5';
        decisionPrompt = "An armed guard catches you trying to find a weapon to steal, he is equipped with an H&K UMP5";
        if (lowRank) decisionPrompt += ". He looks far more experienced than you.";
      } else {
        foundMotorbike = true;
        decisionPrompt = "You notice a motorbike with the keys still in the ignition.";
      }
    }

    // STEP B: Run everything inside a single atomic transaction ============================================
    const txResult = await db.runTransaction(async (transaction) => {
      const freshSnap = await transaction.get(docRef);
      if (!freshSnap.exists) throw new Error('Player not found');

      let p = freshSnap.data();

      // === Re-check death inside transaction (they may have just been killed) ===
      if (p.dead) throw new Error('Dead');

      p.experience = Math.max(0, Number(p.experience) || 0);
      p.skill = Math.max(0, Number(p.skill) || 0);
      p.intelligence = Math.max(0, Number(p.intelligence) || 0);
      p.marksmanship = Math.max(0, Number(p.marksmanship) || 0);
      p.strength = Math.max(0, Number(p.strength) || 0);
      p.stealth = Math.max(0, Number(p.stealth) || 0);
      p.balance = Math.max(0, Number(p.balance) || 0);
      p.health = Math.max(0, Number(p.health) || 100);

      // Make sure completedCourses is always a valid array
      if (!Array.isArray(p.completedCourses)) {
        p.completedCourses = [];
      }

      // Make sure location is a string
      if (typeof p.location !== 'string') {
        p.location = 'Riverstone'; // safe default
      }

      const exp = p.experience || 0;
      cleanupExpiredCrimeFreeze(p);

      // === Re-check prison inside transaction ===
      if (p.prisonEndTime && Date.now() < p.prisonEndTime) {
        throw new Error('In prison');
      }

      // Re-check cooldown inside transaction
      const freshLast = level === "low" ? (p.lastLowLevelOp || 0)
                       : level === "mid" ? (p.lastMidLevelOp || 0)
                       : (p.lastHighLevelOp || 0);

      if (Date.now() - freshLast < cooldownTime) {
        throw new Error('On cooldown');
      }

      // Call the extracted function (pure)
      const outcome = resolveOperation(p, operation, level, exp, guardGun, foundMotorbike);

      // Worn armor loses Armor Health when it took part of the damage. With the
      // motorbike, damage waits for the player's choice (see guard_decision.js).
      if (!outcome.isCaught && !foundMotorbike) {
        const destroyed = wearArmor(p);
        if (!outcome.shouldDie) {
          outcome.armorNotice = destroyedArmorText(destroyed);
          outcome.message += outcome.armorNotice;
        }
      }

      // The reward waits until the player has chosen
      let pendingDecision = null;
      if (!outcome.isCaught && !outcome.shouldDie) {
        if (guardGun) {
          pendingDecision = createPendingDecision(operation, guardGun, lowRank, p.displayName, outcome);
        } else if (foundMotorbike) {
          pendingDecision = createMotorbikeDecision(operation, level, p.displayName, outcome);
          // XP and damage depend on the choice too
          outcome.expGain = 0;
          outcome.rawDamage = 0;
          outcome.actualDamage = 0;
        }
      }
      if (pendingDecision) {
        p.pendingOpDecision = pendingDecision;
        outcome.money = 0;
        outcome.message = decisionPrompt;
      }

      // Apply the outcome inside the transaction
      if (outcome.isCaught) {
        p.prisonEndTime = Date.now() + getPrisonSentenceMs(operation, exp);
      } else {
        p.balance = (p.balance || 0) + outcome.money;
        p.health = Math.max(0, p.health - outcome.actualDamage);
        p.health = Math.min(p.health, p.maxHealth || 100);

        p = await addExperienceAndGrantPoints(docRef, p, outcome.expGain);

        if (outcome.stolenWeapon) {
          p.inventory.push(outcome.stolenWeapon);
        }
        if (outcome.epinephrine) {
          p.inventory.push(outcome.epinephrine);
        }
        if (outcome.bpc157) {
          p.inventory.push(outcome.bpc157);
        }
        if (outcome.bulletsStolen > 0) {
          p.bullets = (p.bullets || 0) + outcome.bulletsStolen;
        }

        const cooldownStartTime = outcome.boneCooldownTime || Date.now();
        if (level === "low") p.lastLowLevelOp = cooldownStartTime;
        else if (level === "mid") p.lastMidLevelOp = cooldownStartTime;
        else if (level === "high") p.lastHighLevelOp = cooldownStartTime;

        if (outcome.shouldDie) {
          p.dead = true;
          p.health = 0;
          p.displayName = null;
          p.displayNameLower = null;
        }

        // ==================== APPLY FREEZE INSIDE TX IF WE PRE-DECIDED (ATOMIC WITH LOOT) ====================
        // Uses the pre-chosen target (stable across retries). Amount is known now.
        if (freezeTargetName && !outcome.isCaught) {
          const nowTx = Date.now();
          const thisFreezeUntil = nowTx + CRIME_FREEZE_MS;

          if (!p.crimeFreezeUntil || p.crimeFreezeUntil < thisFreezeUntil) {
            p.crimeFreezeUntil = thisFreezeUntil;
          }
          p.frozenCrimeMoney = (p.frozenCrimeMoney || 0) + outcome.money;

          if (outcome.stolenWeapon) {
            outcome.stolenWeapon.frozenUntil = p.crimeFreezeUntil;
          }
          if (outcome.epinephrine) {
            outcome.epinephrine.frozenUntil = p.crimeFreezeUntil;
          }
          if (outcome.bpc157) {
            outcome.bpc157.frozenUntil = p.crimeFreezeUntil;
          }
        }
      }

      transaction.set(docRef, p);

      return {
        p,
        outcome,
        pendingDecision,
        prisonEndTime: p.prisonEndTime || 0,
        diedThisOperation: outcome.shouldDie,
        oldDisplayName: outcome.oldDisplayName,
        oldBalance: outcome.oldBalance,
        // Freeze metadata for post-tx handling (only meaningful if freezeTargetName was set)
        freezeTargetName,
        actualFrozenAmount: (freezeTargetName && !outcome.isCaught) ? outcome.money : 0,
        crimeTextForAlert
      };
    });

    // STEP C: Things that happen AFTER successful transaction (only on commit) ============================================
    const { 
      p, outcome, pendingDecision, prisonEndTime, diedThisOperation, oldDisplayName, oldBalance,
      freezeTargetName: txFreezeTarget, actualFrozenAmount, crimeTextForAlert: txCrimeText
    } = txResult;

    if (outcome.isCaught) {
      imprisonedPlayers.set(p.displayName, prisonEndTime);
    }

    // ==================== RECORD JUSTICE OPPORTUNITY + SEND ALERT (only after successful atomic commit) ====================
    if (txFreezeTarget && actualFrozenAmount > 0 && crimeWitnessOpportunities && freezeTargetSocket) {
      const now = Date.now();

      if (!crimeWitnessOpportunities.has(txFreezeTarget)) {
        crimeWitnessOpportunities.set(txFreezeTarget, new Map());
      }

      const opportunities = crimeWitnessOpportunities.get(txFreezeTarget);

      // Create the opportunity object
const opportunityObj = {
  expiry: now + JUSTICE_WINDOW_MS,
  frozenAmount: actualFrozenAmount
};

// === Start a precise 6-second timer ===
// If the witness does nothing, this timer will unfreeze the criminal's loot exactly on time.
const timeoutId = setTimeout(async () => {
  try {
    // Double-check: Does this opportunity still exist? (witness might have acted)
    const stillExists = crimeWitnessOpportunities.has(txFreezeTarget) &&
                        crimeWitnessOpportunities.get(txFreezeTarget).has(p.displayName);

    if (stillExists) {
      console.log(`[JUSTICE] 6s window expired with no action from ${txFreezeTarget} on ${p.displayName} → auto-unfreezing loot (ignored)`);
      
      // Unfreeze the criminal's money and items
      await clearCrimeFreezeForPlayer(db, p.displayName).catch(console.error);
      
      // Remove the opportunity from the map
      const opps = crimeWitnessOpportunities.get(txFreezeTarget);
      if (opps) {
        opps.delete(p.displayName);
        if (opps.size === 0) {
          crimeWitnessOpportunities.delete(txFreezeTarget);
        }
      }
    }
  } catch (err) {
    console.error('[JUSTICE] Error in 6s auto-unfreeze timeout:', err);
  }
}, JUSTICE_WINDOW_MS);   // This is 6000 milliseconds = 6 seconds

// Attach the timer ID to the opportunity so we can cancel it later if witness acts
opportunityObj.timeoutId = timeoutId;

// Save the opportunity
opportunities.set(p.displayName, opportunityObj);

      console.log(`[JUSTICE] Recorded opportunity for ${txFreezeTarget} to deliver justice on ${p.displayName} (amount: $${actualFrozenAmount})`);

      // Only alert if the target is still online right now
      if (onlineSockets.has(txFreezeTarget)) {
        freezeTargetSocket.emit('crime-alert', {
          message: txCrimeText,
          perpetrator: p.displayName
        });
      }

      // Set cooldown ONLY on successful processing
      crimeAlertCooldowns.set(txFreezeTarget, now + ALERT_COOLDOWN_MS);
    }

    // Broadcast prison list
    const prisonList = Array.from(imprisonedPlayers, ([displayName, prisonEndTime]) => ({
      displayName,
      prisonEndTime
    }));
    io.emit('prison-list-update', { list: prisonList, serverTime: Date.now() });

    if (!outcome.isCaught && outcome.money > 0) {
      // Pass the full player so hasAdvancedBookkeeping can see completedCourses
      // and include a timestamp for Advanced Bookkeeping players.
      // The money is already in p.balance, so take it off to get the balance before.
      await logTransaction(socket, outcome.money, operation, { ...p, balance: p.balance - outcome.money }, docRef);
    }

    // Getting caught or dying never leads to a decision
    const requiresDecision = decisionRolled && !outcome.isCaught && !outcome.shouldDie;

    if (pendingDecision) {
      startGuardDecision(db, socket, email, pendingDecision, guardDeps);
    }

    socket.emit('operation-result', {
      operation,
      money: outcome.money,
      rawDamage: outcome.rawDamage,
      actualDamage: outcome.actualDamage,
      totalDefense: outcome.isCaught ? 0 : outcome.totalDefense,
      message: outcome.message,
      armorNotice: outcome.armorNotice || '', // on its own too: the app writes its own text for muggings
      isCaught: outcome.isCaught,
      prisonEndTime,
      stolenWeapon: outcome.stolenWeapon,
      epinephrine: outcome.epinephrine,
      thanksToMarksmanship: outcome.thanksToMarksmanship || null,
      bpc157: outcome.bpc157,
      bulletsStolen: outcome.bulletsStolen,
      requiresDecision,
      decisionPrompt: requiresDecision ? decisionPrompt : null,
      // Only for real choices: the app answers with 'operation-decision'
      decisionId: pendingDecision ? pendingDecision.id : null,
      decisionOptions: pendingDecision ? decisionFor(pendingDecision).options : null,
      decisionImage: pendingDecision && foundMotorbike ? MOTORBIKE : null,
      decisionMs: pendingDecision ? DECISION_MS : 0
    });

    socket.emit('update-stats', prepareForClient(p));

    if (diedThisOperation && oldDisplayName) {
      removeFromOnlineList(oldDisplayName);
      await markPlayerAsDead(db, p, email, oldDisplayName, io);
      socket.emit('player-died');
      // Note: The clearCrimeFreezeForPlayer call was removed here because
      // markPlayerAsDead (in combat2.js) now handles it via its DEATH GUARD.
    }

  } catch (error) {
    if (error.message === 'On cooldown') return;
    if (error.message === 'In prison') return;
    if (error.message === 'Dead') {
      sendDeadRefusal(socket, data.operation);
      return;
    }

    console.error('[OPERATION ERROR]', error);
    socket.emit('error', { message: 'Operation failed. Please try again.' });
  }
}

module.exports = { handleExecuteOperation, getOpCashForClient };
