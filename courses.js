const admin = require('firebase-admin');
const { logTransaction, prepareForClient, hasAdvancedBookkeeping, getAvailableBalance, frozenMoneyNote } = require('./utils');
const { syncPartyTeamSynergy } = require('./specialOperations.js');
const { restampPlayerEstateRates } = require('./properties');


const ESTATE_COURSE_IDS = new Set([
  'property-acumen',
  'advanced-property-acumen',
  'exceptional-property-acumen'
]);

const TEAM_SYNERGY_IDS = new Set([
  'team-synergy',
  'advanced-team-synergy',
  'exceptional-team-synergy'
]);

// Courses whose effect must turn on at completionTime, even after a restart.
const EFFECT_COURSE_IDS = new Set([
  ...ESTATE_COURSE_IDS,
  ...TEAM_SYNERGY_IDS
]);

const courseTemplates = [
  {
    id: "team-synergy",
    name: "Team Synergy",
    cost: 2000,
    durationMinutes: 2,
    effect: "Increases the overall power of a Special Operation party by 2.5%",
    requirements: "None"
  },
  {
    id: "advanced-team-synergy",
    name: "Advanced Team Synergy",
    cost: 4000,
    durationMinutes: 2,
    effect: "Increases the overall power of a Special Operation party by 5%",
    requirements: "Team Synergy completed and minimum skill, intelligence and marksmanship of 1."
  },
  {
    id: "exceptional-team-synergy",
    name: "Exceptional Team Synergy",
    cost: 6000,
    durationMinutes: 2,
    effect: "Increases the overall power of a Special Operation party by 7.5%",
    requirements: "Team Synergy completed and minimum skill, intelligence and marksmanship of 2."
  },
  {
    id: "street-tactics",
    name: "Street Tactics",
    cost: 2000,
    durationMinutes: 2,
    effect: "Increases the amount of money and exp gained from mugging passerbys",
    requirements: "None"
  },
  {
    id: "advanced-street-tactics",
    name: "Advanced Street Tactics",
    cost: 4000,
    durationMinutes: 2,
    effect: "Further increases the amount of money and exp gained from mugging passerbys and looting grocery stores.",
    requirements: "Street Tactics completed and minimum Skill of 1 and minimum marksmanship of 1"
  },
  {
    id: "exceptional-street-tactics",
    name: "Exceptional Street Tactics",
    cost: 6000,
    durationMinutes: 2,
    effect: "Further increases the amount of money and exp gained from mugging passerbys and all other low level ops.",
    requirements: "Advanced Street Tactics completed and minimum Skill of 2 and minimum marksmanship of 2"
  },
  {
    id: "marksmanship-master",
    name: "Marksmanship Mastery",
    cost: 5200,
    durationMinutes: 180,
    effect: "+25 Marksmanship • +12% weapon bonus",
    requirements: "Rank: Sergeant+ • Intelligence 8+"
  },
  {
    id: "taxi-management",
    name: "Taxi Fleet Management",
    cost: 1800,
    durationMinutes: 60,
    effect: "+20% taxi job income • Unlock driver scouting discount",
    requirements: "Own at least 1 vehicle in fleet"
  },
  {
    id: "fleet-expansion",
    name: "Fleet Expansion",
    cost: 3500,
    durationMinutes: 45,
    effect: "Increases maximum taxi fleet size from 6 to 10",
    requirements: "None"
  },
  {
    id: "advanced-fleet-expansion",
    name: "Advanced Fleet Expansion",
    cost: 7500,
    durationMinutes: 60,
    effect: "Increases maximum taxi fleet size from 10 to 12",
    requirements: "Fleet Expansion completed"
  },
  {
    id: "hr-research",
    name: "Human Resource Research",
    cost: 2500,
    durationMinutes: 2,
    effect: "Increases the average quality of the drivers you will scout in Taxi Tycoon.",
    requirements: "None"
  },
  {
    id: "hr-research-advanced",
    name: "Advanced Human Resource Research",
    cost: 5000,
    durationMinutes: 2,
    effect: "Further increases the average quality of the drivers you will scout in Taxi Tycoon.",
    requirements: "Human Resource Research completed and a minimum Intelligence of 2."
  },
  {
    id: "hr-research-exceptional",
    name: "Exceptional Human Resource Research",
    cost: 7000,
    durationMinutes: 2,
    effect: "Further increases the average quality of the drivers you will scout in Taxi Tycoon.",
    requirements: "Advanced Human Resource Research completed and a minimum Intelligence of 4."
  },
  {
    id: "property-acumen",
    name: "Estate Management",
    cost: 8000,
    durationMinutes: 2,
    effect: "Increase the income of all owned properties by 1%",
    requirements: "Minimum intelligence of 2"
  },
  {
    id: "advanced-property-acumen",
    name: "Advanced Estate Management",
    cost: 20000,
    durationMinutes: 2,
    effect: "Further increase the income of all owned properties by another 1%",
    requirements: "Estate Management finished and minimum intelligence of 4"
  },
  {
    id: "exceptional-property-acumen",
    name: "Exceptional Estate Management",
    cost: 45000,
    durationMinutes: 2,
    effect: "Further increase the income of all owned properties by another 1%",
    requirements: "Advanced Estate Management finished and minimum intelligence of 6"
  },
  {
    id: "stealth-operations",
    name: "Stealth & Infiltration",
    cost: 4100,
    durationMinutes: 150,
    effect: "+18 Stealth • Lower prison chance on operations",
    requirements: "Rank: Lieutenant+"
  },
  {
    id: "intelligence-network",
    name: "Intelligence Network Building",
    cost: 6700,
    durationMinutes: 240,
    effect: "+22 Intelligence • +10% hit success chance",
    requirements: "Rank: Major+"
  },
  // ==================== BOOKKEEPING COURSES ====================
  {
    id: "bookkeeping",
    name: "Bookkeeping",
    cost: 4500,
    durationMinutes: 2, // 2 minutes for testing 45 minutes for release (15 minutes with ads)
    effect: "Unlocks the Transaction History widget on your dashboard (summarised view)",
    requirements: "None"
  },
  {
    id: "advanced-bookkeeping",
    name: "Advanced Bookkeeping",
    cost: 6000,
    durationMinutes: 2, // 2 minutes for testing 70 minutes for release (20 minutes with ads)
    effect: "Unlocks more financial data",
    requirements: "Bookkeeping completed"
  }
];

// ==================== UNIFIED COURSE LIST ====================
function getUnifiedCourses(playerData) {
  const now = Date.now();

  return courseTemplates.map(template => {
    const completedCourse = (playerData.completedCourses || [])
      .find(c => c.id === template.id);

    if (completedCourse && completedCourse.completionTime <= now) {
      return {
        ...template,
        status: 'completed'
      };
    }

    if (completedCourse && completedCourse.completionTime > now) {
      const remainingMs = completedCourse.completionTime - now;
      const totalMs = template.durationMinutes * 60 * 1000;
      return {
        ...template,
        status: 'inProgress',
        completionTime: completedCourse.completionTime,
        progress: Math.max(0, 1 - (remainingMs / totalMs)),
        remainingMs: remainingMs,
      };
    }

    // HR chain logic
    if (template.id === "hr-research-advanced") {
      const basicCompleted = (playerData.completedCourses || [])
        .some(c => c.id === "hr-research" && c.completionTime <= now);
      if (!basicCompleted) return null;
    }

    if (template.id === "hr-research-exceptional") {
      const advancedCompleted = (playerData.completedCourses || [])
        .some(c => c.id === "hr-research-advanced" && c.completionTime <= now);
      if (!advancedCompleted) return null;
    }

    // Street Tactics chain logic
    if (template.id === "advanced-street-tactics") {
      const basicCompleted = (playerData.completedCourses || [])
        .some(c => c.id === "street-tactics" && c.completionTime <= now);
      if (!basicCompleted) return null;
    }

    if (template.id === "exceptional-street-tactics") {
      const advancedCompleted = (playerData.completedCourses || [])
        .some(c => c.id === "advanced-street-tactics" && c.completionTime <= now);
      if (!advancedCompleted) return null;
    }

    // Team Synergy chain logic
    if (template.id === "advanced-team-synergy") {
      const basicCompleted = (playerData.completedCourses || [])
        .some(c => c.id === "team-synergy" && c.completionTime <= now);
      if (!basicCompleted) return null;
    }

    if (template.id === "exceptional-team-synergy") {
      const advancedCompleted = (playerData.completedCourses || [])
        .some(c => c.id === "advanced-team-synergy" && c.completionTime <= now);
      if (!advancedCompleted) return null;
    }

    // ==================== ESTATE MANAGEMENT CHAIN ====================
    if (template.id === "advanced-property-acumen") {
      const basicDone = (playerData.completedCourses || [])
        .some(c => c.id === "property-acumen" && c.completionTime <= now);
      if (!basicDone) return null;
    }

    if (template.id === "exceptional-property-acumen") {
      const advancedDone = (playerData.completedCourses || [])
        .some(c => c.id === "advanced-property-acumen" && c.completionTime <= now);
      if (!advancedDone) return null;
    }

    // ==================== BOOKKEEPING CHAIN ====================
    if (template.id === "advanced-bookkeeping") {
      const basicCompleted = (playerData.completedCourses || [])
        .some(c => c.id === "bookkeeping" && c.completionTime <= now);
      if (!basicCompleted) return null;
    }

    // ==================== FLEET EXPANSION CHAIN ====================
    if (template.id === "advanced-fleet-expansion") {
      const basicCompleted = (playerData.completedCourses || [])
        .some(c => c.id === "fleet-expansion" && c.completionTime <= now);
      if (!basicCompleted) return null;
    }

    return {
      ...template,
      status: 'available',
    };
  }).filter(Boolean);
}

function courseIsFinished(player, id, now) {
  return (player.completedCourses || []).some(
    (c) => c.id === id && (c.completionTime ?? 0) <= now
  );
}

function earliestFutureEffect(player, now) {
  let next = null;
  for (const course of player.completedCourses || []) {
    if (!EFFECT_COURSE_IDS.has(course.id)) continue;
    const at = course.completionTime || 0;
    if (at > now && (next == null || at < next)) next = at;
  }
  return next;
}

// Same rules as the old purchase checks. Returns a message, or null if enrollment is allowed.
function getCourseEnrollError(player, course, now) {
  const money = getAvailableBalance(player); // frozen crime money can't be spent
  if ((player.completedCourses || []).some((c) => c.id === course.id)) {
    return `You have already enrolled in ${course.name}.`;
  }

  if (course.id === "hr-research-advanced") {
    const errors = [];
    if (money < 5000) errors.push("$5000" + frozenMoneyNote(player, 5000));
    if ((player.intelligence || 0) < 2) errors.push("Intelligence level of 2");
    if (!courseIsFinished(player, "hr-research", now)) errors.push("completed Human Resource Research");
    if (errors.length === 1) return `You need ${errors[0]} to enroll in Advanced Human Resource Research.`;
    if (errors.length > 1) return `You are missing: ${errors.join(', ')} to enroll in Advanced Human Resource Research.`;
  }

  if (course.id === "hr-research-exceptional") {
    const errors = [];
    if (money < 7000) errors.push("$7000" + frozenMoneyNote(player, 7000));
    if ((player.intelligence || 0) < 4) errors.push("Intelligence level of 4");
    if (!courseIsFinished(player, "hr-research-advanced", now)) errors.push("completed Advanced Human Resource Research");
    if (errors.length === 1) return `You need ${errors[0]} to enroll in Exceptional Human Resource Research.`;
    if (errors.length > 1) return `You are missing: ${errors.join(', ')} to enroll in Exceptional Human Resource Research.`;
  }

  if (course.id === "advanced-street-tactics") {
    const errors = [];
    if (money < 4000) errors.push("$4000" + frozenMoneyNote(player, 4000));
    if ((player.skill || 0) < 1) errors.push("Skill level of 1");
    if ((player.marksmanship || 0) < 1) errors.push("Marksmanship level of 1");
    if (!courseIsFinished(player, "street-tactics", now)) errors.push("completed Street Tactics");
    if (errors.length === 1) return `You need ${errors[0]} to enroll in Advanced Street Tactics.`;
    if (errors.length > 1) return `You are missing: ${errors.join(', ')} to enroll in Advanced Street Tactics.`;
  }

  if (course.id === "exceptional-street-tactics") {
    const errors = [];
    if (money < 6000) errors.push("$6000" + frozenMoneyNote(player, 6000));
    if ((player.skill || 0) < 2) errors.push("Skill level of 2");
    if ((player.marksmanship || 0) < 2) errors.push("Marksmanship level of 2");
    if (!courseIsFinished(player, "advanced-street-tactics", now)) errors.push("completed Advanced Street Tactics");
    if (errors.length === 1) return `You need ${errors[0]} to enroll in Exceptional Street Tactics.`;
    if (errors.length > 1) return `You are missing: ${errors.join(', ')} to enroll in Exceptional Street Tactics.`;
  }

  if (course.id === "property-acumen" && (player.intelligence || 0) < 2) {
    return "You need Intelligence level of 2 to enroll in Estate Management.";
  }

  if (course.id === "advanced-property-acumen") {
    const errors = [];
    if ((player.intelligence || 0) < 4) errors.push("Intelligence level of 4");
    if (!courseIsFinished(player, "property-acumen", now)) errors.push("finished Estate Management");
    if (errors.length > 0) return `You need ${errors.join(" and ")} to enroll in Advanced Estate Management.`;
  }

  if (course.id === "exceptional-property-acumen") {
    const errors = [];
    if ((player.intelligence || 0) < 6) errors.push("Intelligence level of 6");
    if (!courseIsFinished(player, "advanced-property-acumen", now)) errors.push("finished Advanced Estate Management");
    if (errors.length > 0) return `You need ${errors.join(" and ")} to enroll in Exceptional Estate Management.`;
  }

  if (course.id === "advanced-bookkeeping") {
    const errors = [];
    if (money < 6000) errors.push("$6000" + frozenMoneyNote(player, 6000));
    if (!courseIsFinished(player, "bookkeeping", now)) errors.push("completed Bookkeeping");
    if (errors.length === 1) return `You need ${errors[0]} to enroll in Advanced Bookkeeping.`;
    if (errors.length > 1) return `You are missing: ${errors.join(', ')} to enroll in Advanced Bookkeeping.`;
  }

  if (course.id === "advanced-fleet-expansion") {
    const errors = [];
    if (money < 7500) errors.push("$7500" + frozenMoneyNote(player, 7500));
    if (!courseIsFinished(player, "fleet-expansion", now)) errors.push("completed Fleet Expansion");
    if (errors.length === 1) return `You need ${errors[0]} to enroll in Advanced Fleet Expansion.`;
    if (errors.length > 1) return `You are missing: ${errors.join(', ')} to enroll in Advanced Fleet Expansion.`;
  }

  if (money < course.cost) return `Not enough money${frozenMoneyNote(player, course.cost)}.`;
  return null;
}

async function handleRequestCourses(db, socket) {
  const email = socket.data.email;
  if (!email) return;

  const doc = await db.collection('players').doc(email).get();
  const playerData = doc.exists ? doc.data() : {};

  const unifiedCourses = getUnifiedCourses(playerData);

  socket.emit('courses-list', unifiedCourses);
}

// ==================== FINISH ALARM ====================
// The alarm time is written on the player as nextCourseEffectAt.
// The in-memory timer is only a convenience. Startup reads the field again.
const effectPending = new Map();
const effectProcessing = new Set();
let effectTimer = null;
let effectDeps = null;
let syncTeam = syncPartyTeamSynergy;

function rememberEffectDeps(db, onlineSockets) {
  effectDeps = {
    db: db || (effectDeps && effectDeps.db) || null,
    onlineSockets: onlineSockets || (effectDeps && effectDeps.onlineSockets) || null
  };
}

function armCourseEffectTimer() {
  if (effectTimer) clearTimeout(effectTimer);
  effectTimer = null;

  let earliest = Infinity;
  for (const at of effectPending.values()) {
    if (at < earliest) earliest = at;
  }
  if (earliest === Infinity) return;

  const delay = Math.max(0, earliest - Date.now());
  effectTimer = setTimeout(() => {
    processDueCourseEffects().catch((err) => {
      console.error('[COURSE] effect timer failed:', err.message || err);
    });
  }, Math.min(delay + 50, 2147483647));
}

// A later course must not cover an earlier finish already held in memory.
function scheduleCourseEffect(email, when) {
  if (!email || typeof when !== 'number') return;
  const current = effectPending.get(email);
  if (current == null || when < current) {
    effectPending.set(email, when);
  }
  armCourseEffectTimer();
}

async function rescheduleCourseEffects(db, email, markChecked = false) {
  const ref = db.collection('players').doc(email);
  const result = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return { missing: true };

    const player = snap.data();
    const now = Date.now();
    const next = earliestFutureEffect(player, now);
    const updates = {};

    if (next) {
      if (player.nextCourseEffectAt !== next) updates.nextCourseEffectAt = next;
    } else if (player.nextCourseEffectAt != null) {
      updates.nextCourseEffectAt = admin.firestore.FieldValue.delete();
    }

    // Remember that finished courses were handled, so the next login does not repeat the work.
    if (markChecked) updates.lastCourseEffectCheck = now;

    if (Object.keys(updates).length > 0) tx.update(ref, updates);
    return { next };
  });

  if (!result || result.missing) {
    effectPending.delete(email);
    armCourseEffectTimer();
    return null;
  }

  if (result.next) scheduleCourseEffect(email, result.next);
  else {
    effectPending.delete(email);
    armCourseEffectTimer();
  }
  return result.next;
}

async function applyCourseEffects(db, email, onlineSockets) {
  if (!email || !db) return false;
  if (effectProcessing.has(email)) return true;
  effectProcessing.add(email);

  try {
    const snap = await db.collection('players').doc(email).get();
    if (!snap.exists) {
      effectPending.delete(email);
      return true;
    }

    const player = snap.data();
    const now = Date.now();
    const courses = player.completedCourses || [];
    const party = player.activeSpecialOperationParty;

    const estateJustFinished = courses.some(
      (c) => ESTATE_COURSE_IDS.has(c.id) && (c.completionTime ?? 0) <= now && (c.completionTime ?? 0) > (player.lastCourseEffectCheck || 0)
    );
    const estateFinished = courses.some(
      (c) => ESTATE_COURSE_IDS.has(c.id) && (c.completionTime ?? 0) <= now
    );
    if (estateJustFinished || estateFinished) {
      await restampPlayerEstateRates(db, email, onlineSockets);
    }

    const synergyFinished = courses.some(
      (c) => TEAM_SYNERGY_IDS.has(c.id) && (c.completionTime ?? 0) <= now
    );
    if (synergyFinished && party && party.leaderEmail === email) {
      await syncTeam(db, email, { onlineSockets });
    }

    await rescheduleCourseEffects(db, email, true);
    return true;
  } catch (err) {
    console.error(`[COURSE] applyCourseEffects failed for ${email}:`, err.message || err);
    scheduleCourseEffect(email, Date.now() + 15000);
    return false;
  } finally {
    effectProcessing.delete(email);
  }
}

async function processDueCourseEffects() {
  if (!effectDeps || !effectDeps.db) return;

  const now = Date.now();
  const due = [];
  for (const [email, when] of effectPending) {
    if (when <= now) due.push(email);
  }

  for (const email of due) {
    effectPending.delete(email);
    await applyCourseEffects(effectDeps.db, email, effectDeps.onlineSockets);
  }

  armCourseEffectTimer();
}

async function startCourseEffectScheduler(db, deps = {}) {
  rememberEffectDeps(db, deps.onlineSockets);
  if (deps.syncPartyTeamSynergy) syncTeam = deps.syncPartyTeamSynergy;

  const snap = await db.collection('players').where('nextCourseEffectAt', '>', 0).get();
  const now = Date.now();

  for (const doc of snap.docs) {
    const when = doc.data().nextCourseEffectAt;
    if (typeof when !== 'number') continue;
    if (when <= now) await applyCourseEffects(db, doc.id, deps.onlineSockets);
    else effectPending.set(doc.id, when);
  }

  armCourseEffectTimer();
  console.log(`[COURSE] Effect scheduler restored ${effectPending.size} pending finish alarm(s).`);
}

// The phone names one course. If that course is not a timed effect,
// or its saved finish time is still in the future, do nothing and write nothing.
async function handleCourseCompleted(db, email, onlineSockets, courseId) {
  if (!email || typeof courseId !== 'string') return;
  if (!EFFECT_COURSE_IDS.has(courseId)) return;

  rememberEffectDeps(db, onlineSockets);

  const snap = await db.collection('players').doc(email).get();
  if (!snap.exists) return;

  const player = snap.data();
  const now = Date.now();
  const entry = (player.completedCourses || []).find((c) => c.id === courseId);
  if (!entry || typeof entry.completionTime !== 'number' || entry.completionTime > now) {
    return;
  }

  // This finish was already applied. A repeat message must not write again.
  const lastCheck = player.lastCourseEffectCheck || 0;
  const alarmDue = typeof player.nextCourseEffectAt === 'number'
    && player.nextCourseEffectAt <= now;
  if (entry.completionTime <= lastCheck && !alarmDue) return;

  await applyCourseEffects(db, email, onlineSockets);
  armCourseEffectTimer();
}

// On connect: arm a countdown that is still running, or turn on an effect
// that finished while the alarm was missing. lastCourseEffectCheck stops
// this from rewriting rent on every later login.
async function catchUpCourseEffectsOnConnect(db, email, onlineSockets) {
  if (!email || !db) return;
  rememberEffectDeps(db, onlineSockets);

  const snap = await db.collection('players').doc(email).get();
  if (!snap.exists) return;

  const player = snap.data();
  const now = Date.now();
  const lastCheck = player.lastCourseEffectCheck || 0;
  const courses = player.completedCourses || [];

  const finishedSinceCheck = courses.some((c) =>
    EFFECT_COURSE_IDS.has(c.id) &&
    (c.completionTime ?? 0) <= now &&
    (c.completionTime ?? 0) > lastCheck
  );
  const alarmDue = typeof player.nextCourseEffectAt === 'number'
    && player.nextCourseEffectAt <= now;
  const upcoming = earliestFutureEffect(player, now);
  const alarmWrong = upcoming != null && player.nextCourseEffectAt !== upcoming;

  if (finishedSinceCheck || alarmDue) {
    await applyCourseEffects(db, email, onlineSockets);
    return;
  }

  if (alarmWrong) {
    await rescheduleCourseEffects(db, email, false);
  }
}

async function handlePurchaseCourse(db, socket, courseId, deps = {}) {
  const email = socket.data.email;
  if (!email) return;

  if (deps.syncPartyTeamSynergy) syncTeam = deps.syncPartyTeamSynergy;
  rememberEffectDeps(db, deps.onlineSockets);

  const course = courseTemplates.find(c => c.id === courseId);
  if (!course) {
    socket.emit('course-result', { success: false, message: 'Course not found.' });
    return;
  }

  const docRef = db.collection('players').doc(email);

  let result;
  try {
    result = await db.runTransaction(async (tx) => {
      const snap = await tx.get(docRef);
      if (!snap.exists) return null;

      const player = snap.data();
      const now = Date.now();
      const message = getCourseEnrollError(player, course, now);
      if (message) return { rejected: message };

      const completionTime = now + (course.durationMinutes * 60 * 1000);
      const entry = {
        id: course.id,
        name: course.name,
        completionTime
      };

      const updates = {
        balance: admin.firestore.FieldValue.increment(-course.cost),
        completedCourses: admin.firestore.FieldValue.arrayUnion(entry)
      };

      // Keep the earliest unfinished effect so a later purchase cannot hide an earlier alarm.
      if (EFFECT_COURSE_IDS.has(course.id)) {
        const existing = player.nextCourseEffectAt;
        const nextAt = (typeof existing === 'number' && existing < completionTime)
          ? existing
          : completionTime;
        updates.nextCourseEffectAt = nextAt;
      }

      tx.update(docRef, updates);
      await logTransaction(
        socket,
        -course.cost,
        `Course Purchased: ${course.name}`,
        player,
        docRef,
        tx
      );

      return {
        newBalance: (player.balance || 0) - course.cost,
        nextCourseEffectAt: updates.nextCourseEffectAt || null
      };
    });
  } catch (err) {
    console.error('[COURSE] purchase failed:', err.message || err);
    socket.emit('course-result', { success: false, message: 'Could not enroll. Try again.' });
    return;
  }

  if (!result) return;
  if (result.rejected) {
    socket.emit('course-result', { success: false, message: result.rejected });
    return;
  }

  if (result.nextCourseEffectAt) {
    scheduleCourseEffect(email, result.nextCourseEffectAt);
  }

  const freshSnap = await docRef.get();
  const updatedPlayer = freshSnap.exists ? freshSnap.data() : {};

  const txPayload = {
    amount: -course.cost,
    description: `Course Purchased: ${course.name}`,
    balanceAfter: result.newBalance
  };
  if (hasAdvancedBookkeeping(updatedPlayer)) {
    txPayload.timestamp = Date.now();
  }
  socket.emit('new-transaction', txPayload);

  socket.emit('update-stats', prepareForClient({
    balance: updatedPlayer.balance,
    completedCourses: updatedPlayer.completedCourses || []
  }));
  socket.emit('courses-list', getUnifiedCourses(updatedPlayer));
  socket.emit('course-result', {
    success: true,
    message: `✅ Enrolled in ${course.name}! Effect activates in ${course.durationMinutes} minutes.`
  });
}

function registerCourseHandlers(socket, { db, onlineSockets, syncPartyTeamSynergy }) {
  socket.on('request-courses', () => {
    handleRequestCourses(db, socket);
  });

  socket.on('purchase-course', async (courseId) => {
    await handlePurchaseCourse(db, socket, courseId, { onlineSockets, syncPartyTeamSynergy });
  });

  socket.on('course-completed', async (courseId) => {
    const email = socket.data.email;
    if (!email || typeof courseId !== 'string') return;
    await handleCourseCompleted(db, email, onlineSockets, courseId);
  });
}

module.exports = {
  courseTemplates,
  handleRequestCourses,
  handlePurchaseCourse,
  startCourseEffectScheduler,
  handleCourseCompleted,
  catchUpCourseEffectsOnConnect,
  registerCourseHandlers
};