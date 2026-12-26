const admin = require('firebase-admin');
const crypto = require('crypto');
const { getRankTitle, prepareForClient, addExperienceAndGrantPoints, isItemFrozen, getAvailableBalance, frozenMoneyNote } = require('./utils.js');
const { weaponTemplates } = require('./weapons.js');
const { armorTemplates } = require('./armor.js');
const { markPlayerAsDead } = require('./combat.js');
const { CREW_LEADER_BONUS } = require('./dna.js');
const { MAX_ARMOR_HEALTH, wearArmor } = require('./armor_health');

// ====================== SPECIAL OPERATIONS MODULE ======================
const specialOperationConfigs = {
  "Raid cartel supply line": {
    positions: ["Operation Leader", "Rifleman", "Driver"],
    maxPlayers: 3
  },
  "Bank Heist": {
    positions: ["Operation Leader", "Rifleman 1", "Rifleman 2", "Driver"],
    maxPlayers: 4
  },
  "Siege military base": {
    positions: ["Operation Leader", "Rifleman 1", "Rifleman 2", "Driver", "Artilleryman"],
    maxPlayers: 5
  }
};

// ==================== SPECIAL OP COOLDOWN ====================
// After an op is executed (success or failure), every crew member must wait
// this long before starting, joining or being invited to another special op.
const SPECIAL_OP_COOLDOWN_MS = 6 * 60 * 60 * 1000; // 6 hours

// Watching ONE rewarded ad per cooldown takes this much off it (or clears it if less is left).
// The reward is only applied when Google's signed callback confirms the ad was
// completed (see adVerification.js and the /admob/ssv route in server.js).
const SPECIAL_OP_AD_REDUCTION_MS = 2 * 60 * 60 * 1000; // 2 hours

// TESTING ONLY: when set, a watched ad sets the remaining cooldown to this
// instead of taking SPECIAL_OP_AD_REDUCTION_MS off. Set to null before release.
const SPECIAL_OP_AD_TEST_REMAINING_MS = 2 * 60 * 1000; // 2 minutes
// How long an ad session handed to the app stays valid.
const SPECIAL_OP_AD_SESSION_MS = 15 * 60 * 1000;
const SPECIAL_OP_AD_PURPOSE = 'special-op-cooldown';

// TESTING ONLY. With ALLOW_UNVERIFIED_ADS=true the server also accepts the app's
// own report that an ad finished, so the flow can be tested before AdMob
// server-side verification is set up. Anyone with a modified app could then
// skip ads, so this must NEVER be on in production. Off unless set exactly to "true".
function unverifiedAdsAllowed() {
  return process.env.ALLOW_UNVERIFIED_ADS === 'true';
}

// Milliseconds left on a player's special op cooldown (0 when free).
function getSpecialOpCooldownRemaining(playerData, now = Date.now()) {
  return Math.max(0, (Number(playerData?.specialOpCooldownUntil) || 0) - now);
}

// "5h 12m 3s" / "1m 32s" / "45s"
function formatCooldown(ms) {
  const totalSeconds = Math.ceil(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) return `${hours}h ${minutes}m ${seconds}s`;
  return minutes > 0 ? `${minutes}m ${seconds}s` : `${seconds}s`;
}

// New cooldown end time after one ad: 2 hours earlier, or 0 (free) if 2 hours or less was left.
// (Testing: if SPECIAL_OP_AD_TEST_REMAINING_MS is set, 2 minutes left instead.)
function reduceCooldownWithAd(cooldownUntil, now = Date.now()) {
  const remaining = Math.max(0, (Number(cooldownUntil) || 0) - now);
  if (SPECIAL_OP_AD_TEST_REMAINING_MS != null) {
    return remaining <= SPECIAL_OP_AD_TEST_REMAINING_MS ? Number(cooldownUntil) : now + SPECIAL_OP_AD_TEST_REMAINING_MS;
  }
  if (remaining <= SPECIAL_OP_AD_REDUCTION_MS) return 0;
  return Number(cooldownUntil) - SPECIAL_OP_AD_REDUCTION_MS;
}

// ==================== WATCH AD TO SHORTEN COOLDOWN ====================
// Step 1 (socket): the app asks to watch an ad. The server checks the player is
// on cooldown and hasn't used their one ad, then hands out a one-time session id.
// The app attaches that id to the ad, and Google sends it back in its callback.
async function handleSpecialOpAdStart(db, socket) {
  const email = socket.data.email;
  if (!email) return;

  const doc = await db.collection('players').doc(email).get();
  if (!doc.exists) return;
  const p = doc.data();

  if (getSpecialOpCooldownRemaining(p) <= 0) {
    socket.emit('special-op-ad-result', { success: false, message: 'You are not on a special op cooldown.' });
    return;
  }
  if (p.specialOpCooldownAdUsed === true) {
    socket.emit('special-op-ad-result', { success: false, message: 'You have already used your ad for this cooldown.' });
    return;
  }

  const sessionId = crypto.randomBytes(16).toString('hex');
  const now = Date.now();
  await db.collection('adSessions').doc(sessionId).set({
    email,
    purpose: SPECIAL_OP_AD_PURPOSE,
    cooldownUntil: p.specialOpCooldownUntil, // only valid for this cooldown
    createdAt: now,
    expiresAt: now + SPECIAL_OP_AD_SESSION_MS,
    used: false,
  });

  socket.emit('special-op-ad-authorized', { customData: sessionId, allowUnverified: unverifiedAdsAllowed() });
}

// TESTING ONLY: the app reports the ad finished. Refused unless ALLOW_UNVERIFIED_ADS=true.
// Goes through the same checks as a Google-verified reward (valid session, one ad per cooldown).
async function handleUnverifiedSpecialOpAd(db, socket, data) {
  const email = socket.data.email;
  if (!email) return;

  if (!unverifiedAdsAllowed()) {
    console.warn(`[SPECIAL-OP] Refused unverified ad report from ${email} (ALLOW_UNVERIFIED_ADS is off)`);
    return; // stay silent: the real reward comes from Google's callback
  }

  const sessionId = typeof data?.customData === 'string' ? data.customData : '';
  if (!/^[0-9a-f]{32}$/.test(sessionId)) {
    socket.emit('special-op-ad-result', { success: false, message: 'Invalid ad session.' });
    return;
  }

  // The session must belong to this player.
  const sessionDoc = await db.collection('adSessions').doc(sessionId).get();
  if (!sessionDoc.exists || sessionDoc.data().email !== email) {
    socket.emit('special-op-ad-result', { success: false, message: 'Invalid ad session.' });
    return;
  }

  console.warn(`[SPECIAL-OP] ⚠️ Accepting UNVERIFIED ad report from ${email} (ALLOW_UNVERIFIED_ADS=true — testing only)`);
  await handleVerifiedSpecialOpAd(db, {
    custom_data: sessionId,
    transaction_id: `unverified-${sessionId}`,
    ad_unit: null,
  }, { findSocketByEmail: () => socket });
}

// Step 2 (Google → server): called only after verifySsvQuery confirmed Google's
// signature. Applies the reduction at most once per cooldown and once per reward.
// Returns { applied, reason }.
async function handleVerifiedSpecialOpAd(db, params, { findSocketByEmail = () => null } = {}) {
  const sessionId = params.custom_data;
  const transactionId = params.transaction_id;
  if (!sessionId || !transactionId) return { applied: false, reason: 'missing custom_data or transaction_id' };

  const sessionRef = db.collection('adSessions').doc(sessionId);
  const rewardRef = db.collection('adRewards').doc(transactionId);

  let email = null;
  let result;
  try {
    result = await db.runTransaction(async (transaction) => {
      // ---------- Reads ----------
      const sessionDoc = await transaction.get(sessionRef);
      if (!sessionDoc.exists) return { applied: false, reason: 'unknown ad session' };
      const session = sessionDoc.data();
      if (session.purpose !== SPECIAL_OP_AD_PURPOSE) return { applied: false, reason: 'wrong ad session purpose' };
      email = session.email;

      const rewardDoc = await transaction.get(rewardRef);
      if (rewardDoc.exists) return { applied: false, reason: 'duplicate reward', silent: true };

      const playerRef = db.collection('players').doc(email);
      const playerDoc = await transaction.get(playerRef);
      if (!playerDoc.exists) return { applied: false, reason: 'player not found' };
      const p = playerDoc.data();

      // ---------- Checks ----------
      const now = Date.now();
      let reason = null;
      if (session.used) reason = 'ad session already used';
      else if (now > session.expiresAt) reason = 'ad session expired';
      else if (getSpecialOpCooldownRemaining(p, now) <= 0) reason = 'not on cooldown';
      else if (p.specialOpCooldownUntil !== session.cooldownUntil) reason = 'session belongs to an earlier cooldown';
      else if (p.specialOpCooldownAdUsed === true) reason = 'ad already used this cooldown';

      // ---------- Writes ----------
      // Record every verified reward so Google's retries can never apply twice.
      transaction.set(rewardRef, {
        email,
        purpose: SPECIAL_OP_AD_PURPOSE,
        sessionId,
        adUnit: params.ad_unit || null,
        applied: !reason,
        reason,
        at: now,
      });
      transaction.update(sessionRef, { used: true, transactionId });
      if (reason) return { applied: false, reason };

      const until = reduceCooldownWithAd(p.specialOpCooldownUntil, now);
      transaction.update(playerRef, { specialOpCooldownUntil: until, specialOpCooldownAdUsed: true });
      return { applied: true, until };
    });
  } catch (err) {
    console.error('[SPECIAL-OP] Ad reward failed:', err);
    throw err; // the route answers 500 so Google retries
  }

  const socket = email ? findSocketByEmail(email) : null;
  if (socket && !result.silent) {
    if (result.applied) {
      socket.emit('update-stats', { specialOpCooldownUntil: result.until, specialOpCooldownAdUsed: true });
      socket.emit('special-op-ad-result', {
        success: true,
        specialOpCooldownUntil: result.until,
        message: result.until === 0
          ? 'Ad verified — cooldown cleared! You can join or start a special op now.'
          : `Ad verified — ${formatCooldown(result.until - Date.now())} left on your cooldown.`,
      });
    } else {
      socket.emit('special-op-ad-result', { success: false, message: `Ad reward not applied (${result.reason}).` });
    }
  }

  console.log(`[SPECIAL-OP] Verified ad for ${email || 'unknown'}: ${result.applied
    ? `cooldown ${result.until === 0 ? 'cleared' : `now ends ${new Date(result.until).toISOString()}`}`
    : `not applied — ${result.reason}`}`);
  return result;
}

// Helper to create a fresh party object
function createSpecialOperationParty(operation, email, displayName, experience = 0, photoURL = '', marksmanship = 0, completedCourses = [], crewLeaderBonus = false) {
  const config = specialOperationConfigs[operation];
  if (!config) throw new Error(`Unknown special operation: ${operation}`);

  const party = {
    operation,
    leaderEmail: email,
    leaderName: displayName || 'Unknown',
    status: 'recruiting',
    createdAt: Date.now(),
    positions: {},
    overallPower: 0,
    
    // ==================== NEW: Store leader's completed courses ====================
    // This makes the 2.5% Team Synergy bonus (and future advanced versions) fully dynamic
    // and stateless. No background timer needed.
    leaderCompletedCourses: completedCourses,
    leaderCrewBonus: crewLeaderBonus === true   // the leader's innate power (dna.js)
  };

  config.positions.forEach(pos => {
    if (pos === 'Operation Leader') {
      party.positions[pos] = {
        email,
        displayName: displayName || 'Leader',
        photoURL: photoURL || '',
        rank: getRankTitle(experience),
        marksmanship: marksmanship,
      };
    } else {
      party.positions[pos] = null;
    }
  });

  party.overallPower = calculatePartyOverallPower(party);  // ← This will now read leaderCompletedCourses
  return party;
}

function calculatePositionPower(occupant, positionTitle = '') {
  if (!occupant || !occupant.weapon || typeof occupant.weapon.power !== 'number') return 0;

  const marksmanship = occupant.marksmanship || 0;
  let power = occupant.weapon.power * (1 + (marksmanship / 100));

  // +4% Rifleman bonus (applied on top of weapon + marksmanship)
  if (positionTitle && positionTitle.toLowerCase().includes('rifleman')) {
    power *= 1.25;
  }

  return Math.round(power);
}

function calculatePartyOverallPower(party) {
  if (!party || !party.positions) return 0;

  let total = 0;

  // Existing position power calculation (unchanged)
  Object.entries(party.positions).forEach(([positionTitle, occupant]) => {
    total += calculatePositionPower(occupant, positionTitle);
  });

  // ==================== NEW: DYNAMIC TEAM SYNERGY (no flag needed) ====================
  if (party.leaderEmail) {
    // We will pass the leader's completedCourses when we create/sync the party
    // For now, we can fall back to checking the party object if we embed the bonus
    // But the cleanest is to compute it on-the-fly when we have the data.
    const synergyMultiplier = getTeamSynergyMultiplier(party.leaderCompletedCourses || []);
    const leaderMultiplier = party.leaderCrewBonus ? 1 + CREW_LEADER_BONUS : 1;
    total = Math.round(total * synergyMultiplier * leaderMultiplier);
  }

  return total;
}

// New helper (add anywhere in the file)
function getTeamSynergyMultiplier(completedCourses) {
  const now = Date.now();

  const hasExceptional = completedCourses.some(c => 
    c.id === "exceptional-team-synergy" && (c.completionTime ?? 0) <= now
  );
  if (hasExceptional) return 1.075;   // 7.5%

  const hasAdvanced = completedCourses.some(c => 
    c.id === "advanced-team-synergy" && (c.completionTime ?? 0) <= now
  );
  if (hasAdvanced) return 1.05;       // 5%

  const hasBasic = completedCourses.some(c => 
    c.id === "team-synergy" && (c.completionTime ?? 0) <= now
  );
  if (hasBasic) return 1.025;         // 2.5%

  return 1.0;                         // no bonus
}

async function handleInitiateSpecialOp(db, socket, data, logTransaction) {
  const email = socket.data.email;
  if (!email || typeof data?.operation !== 'string') {
    socket.emit('special-op-initiated', { success: false, message: 'Invalid request.' });
    return;
  }

  const docRef = db.collection('players').doc(email);
  const doc = await docRef.get();
  if (!doc.exists) {
    socket.emit('special-op-initiated', { success: false, message: 'Player not found.' });
    return;
  }

  let p = doc.data();

  if (p.dead) {
    socket.emit('special-op-initiated', { success: false, message: 'You are dead and cannot start a special operation.' });
    return;
  }

  // Prevent starting a new one if already in one
  if (p.activeSpecialOperationParty) {
    socket.emit('special-op-initiated', { 
      success: false, 
      message: 'You already have an active special operation.' 
    });
    return;
  }

  const config = specialOperationConfigs[data.operation];
  if (!config) {
    socket.emit('special-op-initiated', { success: false, message: 'Unknown special operation.' });
    return;
  }

  const cooldownLeft = getSpecialOpCooldownRemaining(p);
  if (cooldownLeft > 0) {
    socket.emit('special-op-initiated', {
      success: false,
      message: `You can take part in another special operation in ${formatCooldown(cooldownLeft)}.`
    });
    return;
  }

  const cost = 100;
  if (getAvailableBalance(p) < cost) {
    socket.emit('special-op-initiated', { 
      success: false, 
      message: `Not enough money to initiate this special operation ($100 required)${frozenMoneyNote(p, cost)}.` 
    });
    return;
  }

  // ==================== UPDATED: Pass completedCourses ====================
  const party = createSpecialOperationParty(
    data.operation, 
    email, 
    p.displayName, 
    p.experience || 0, 
    p.photoURL || '', 
    p.marksmanship || 0,
    p.completedCourses || [],
    p.crewLeaderBonus
  );

  // Deduct cost, with a fresh look at the player. Only these fields are saved, so it
  // can't undo something they do at the same moment (like moving a vehicle).
  const before = await db.runTransaction(async (t) => {
    const fresh = (await t.get(docRef)).data();
    if (!fresh || fresh.dead || fresh.activeSpecialOperationParty || getAvailableBalance(fresh) < cost) return null;
    t.update(docRef, {
      balance: fresh.balance - cost,
      activeSpecialOperation: data.operation,          // backward compatibility
      activeSpecialOperationParty: party,              // new full tracking
    });
    return fresh;
  });
  if (!before) {
    socket.emit('special-op-initiated', { success: false, message: 'Could not start the special operation. Please try again.' });
    return;
  }
  await logTransaction(socket, -cost, `Initiated Special Operation: ${data.operation}`, before, docRef);
  p = {
    ...before,
    balance: before.balance - cost,
    activeSpecialOperation: data.operation,
    activeSpecialOperationParty: party,
  };

  socket.emit('update-stats', prepareForClient(p));

  socket.emit('special-op-initiated', { 
    success: true, 
    message: `✅ ${data.operation} launched! Crew is now forming.` 
  });

  console.log(`[SPECIAL-OP] ${p.displayName || email} started "${data.operation}" with full party tracking`);
}

// ==================== SPECIAL OP INVITES ====================
// Every invite is recorded on the server when the leader sends it, in
// specialOpInvites/<leaderEmail>|<inviteeEmail>. Joining is only allowed with a
// matching record for the leader's CURRENT party (same createdAt), operation
// and position, so a player can't join without being invited, can't pick a
// different position, and old invites stop working once a party ends.
function specialOpInviteId(leaderEmail, inviteeEmail) {
  return `${leaderEmail}|${inviteeEmail}`;
}

// Positions a player can be invited to / join (every position except the leader's).
function isJoinablePosition(operation, position) {
  const config = specialOperationConfigs[operation];
  return !!config && typeof position === 'string'
    && position !== 'Operation Leader'
    && config.positions.includes(position);
}

// Checks a leader's invite before it is sent, and records it.
// Returns { ok: true, operation } or { ok: false, message }.
async function recordSpecialOpInvite(db, { leaderEmail, leaderData, inviteeEmail, inviteeData, position }) {
  const party = leaderData?.activeSpecialOperationParty;
  if (!party) return { ok: false, message: 'You are not in a special operation.' };
  if (party.leaderEmail !== leaderEmail) return { ok: false, message: 'Only the Operation Leader can invite players.' };
  if (!isJoinablePosition(party.operation, position)) return { ok: false, message: 'That position does not exist in this operation.' };
  if (party.positions?.[position] != null) return { ok: false, message: `The ${position} position is already filled.` };
  if (inviteeEmail === leaderEmail) return { ok: false, message: 'You cannot invite yourself.' };
  if (inviteeData?.activeSpecialOperationParty) {
    return { ok: false, message: `${inviteeData.displayName || 'That player'} is already in a special operation.` };
  }

  await db.collection('specialOpInvites').doc(specialOpInviteId(leaderEmail, inviteeEmail)).set({
    leaderEmail,
    inviteeEmail,
    operation: party.operation,
    position,
    partyCreatedAt: party.createdAt ?? null,
    createdAt: Date.now(),
  });
  return { ok: true, operation: party.operation };
}

// ==================== ACCEPT INVITE HANDLER ====================
async function handleAcceptSpecialOpInvite(db, socket, data, { onlineSockets }) {
  const joinerEmail = socket.data.email;
  const joinerName = socket.data.displayName;
  const { leaderName, position, operation } = data || {};

  const fail = (message) => socket.emit('special-op-join-result', { success: false, message });

  if (!joinerEmail || typeof leaderName !== 'string' || !leaderName || typeof operation !== 'string') {
    fail('Invalid invite data.');
    return;
  }
  if (!isJoinablePosition(operation, position)) {
    fail('That position does not exist in this operation.');
    return;
  }

  // Find leader
  const leaderQuery = await db.collection('players')
    .where('displayName', '==', leaderName)
    .limit(1)
    .get();

  if (leaderQuery.empty) {
    fail('Leader no longer online or operation cancelled.');
    return;
  }

  const leaderEmail = leaderQuery.docs[0].id;
  if (leaderEmail === joinerEmail) {
    fail('You cannot join your own operation as another position.');
    return;
  }
  const leaderRef = db.collection('players').doc(leaderEmail);
  const joinerRef = db.collection('players').doc(joinerEmail);
  const inviteRef = db.collection('specialOpInvites').doc(specialOpInviteId(leaderEmail, joinerEmail));

  let party;
  try {
    // One transaction, so two players can't take the same position and a
    // player can't join two operations at the same time.
    party = await db.runTransaction(async (transaction) => {
      // ---------- Reads ----------
      const leaderDoc = await transaction.get(leaderRef);
      const joinerDoc = await transaction.get(joinerRef);
      const inviteDoc = await transaction.get(inviteRef);
      if (!leaderDoc.exists) throw new Error('NO_OPERATION');
      if (!joinerDoc.exists) throw new Error('NO_PROFILE');

      const leaderData = leaderDoc.data();
      const joinerData = joinerDoc.data();
      const p = leaderData.activeSpecialOperationParty;

      // ---------- Checks ----------
      if (joinerData.dead) throw new Error('DEAD');
      if (!p || p.leaderEmail !== leaderEmail || p.operation !== operation) throw new Error('NO_OPERATION');

      const invite = inviteDoc.exists ? inviteDoc.data() : null;
      if (!invite
        || invite.operation !== p.operation
        || invite.position !== position
        || (invite.partyCreatedAt ?? null) !== (p.createdAt ?? null)) {
        throw new Error('NOT_INVITED');
      }

      if (joinerData.activeSpecialOperationParty) throw new Error('ALREADY_IN_OP');
      if (Object.values(p.positions || {}).some(m => m?.email === joinerEmail)) throw new Error('ALREADY_IN_OP');
      if (p.positions[position] != null) throw new Error('POSITION_TAKEN');

      const cooldownLeft = getSpecialOpCooldownRemaining(joinerData);
      if (cooldownLeft > 0) {
        const err = new Error('ON_COOLDOWN');
        err.cooldownLeft = cooldownLeft;
        throw err;
      }

      // ---------- Update the party ----------
      // Always refresh the leader's completed courses so Team Synergy is current.
      p.leaderCompletedCourses = leaderData.completedCourses || [];
      p.leaderCrewBonus = leaderData.crewLeaderBonus === true;
      p.positions[position] = {
        email: joinerEmail,
        displayName: joinerName,
        photoURL: joinerData.photoURL || '',
        rank: getRankTitle(joinerData.experience || 0),
        marksmanship: joinerData.marksmanship || 0,
      };
      p.overallPower = calculatePartyOverallPower(p);

      // ---------- Writes ----------
      // Every member's copy of the party, including the new member's.
      const memberEmails = [...await getCurrentMembers(transaction, db, p), joinerEmail];
      for (const memberEmail of memberEmails) {
        const update = { activeSpecialOperationParty: p };
        if (memberEmail === joinerEmail) update.activeSpecialOperation = p.operation;
        transaction.update(db.collection('players').doc(memberEmail), update);
      }
      transaction.delete(inviteRef); // each invite works once
      return p;
    });
  } catch (err) {
    const messages = {
      NO_OPERATION: 'Leader no longer online or operation cancelled.',
      NO_PROFILE: 'Your player profile not found.',
      DEAD: 'You are dead and cannot join a special operation.',
      NOT_INVITED: 'This invite is no longer valid. Ask the leader to invite you again.',
      ALREADY_IN_OP: 'You are already in a special operation.',
      POSITION_TAKEN: 'Position already taken.',
    };
    if (err.message === 'ON_COOLDOWN') {
      fail(`You can take part in another special operation in ${formatCooldown(err.cooldownLeft)}.`);
    } else if (messages[err.message]) {
      fail(messages[err.message]);
    } else {
      console.error('[SPECIAL-OP] Join failed:', err);
      fail('Could not join the operation. Please try again.');
    }
    return;
  }

  // Broadcast fresh party to EVERY member
  const updatedPartyPayload = { party };
  Object.values(party.positions || {}).forEach((member) => {
    if (!member?.displayName) return;
    const memberSocket = onlineSockets.get(member.displayName);
    if (memberSocket) {
      memberSocket.emit('special-op-party-update', updatedPartyPayload);
    }
  });

  socket.emit('special-op-join-result', { success: true, party });
  console.log(`[SPECIAL-OP] ${joinerName} joined ${operation} as ${position}`);
}

// ==================== DECLINE INVITE HANDLER ====================
// Declining cancels the invite on the server, so the player can only join this
// operation if the leader invites them again and they accept that new invite.
async function handleDeclineSpecialOpInvite(db, socket, data) {
  const joinerEmail = socket.data.email;
  const leaderName = data?.leaderName;
  if (!joinerEmail || typeof leaderName !== 'string' || !leaderName) return;

  const leaderQuery = await db.collection('players')
    .where('displayName', '==', leaderName)
    .limit(1)
    .get();
  if (!leaderQuery.empty) {
    const leaderEmail = leaderQuery.docs[0].id;
    await db.collection('specialOpInvites').doc(specialOpInviteId(leaderEmail, joinerEmail)).delete();
  }
  socket.emit('special-op-decline-result', { success: true, leaderName });
}

// ==================== SAVING CHANGES TO A PARTY ====================
// Changes the party a player is in, for every member at once. change(party, player)
// edits the party and returns true if there is something to save.
// Returns the saved party, or null if nothing was saved.
// In one transaction that reads the leader's copy (the one Cancel and Execute clear).
// Otherwise a party that was just cancelled could be saved again, together with the
// weapons that were already given back.
async function updateParty(db, playerEmail, change) {
  const players = db.collection('players');
  return db.runTransaction(async (t) => {
    const player = (await t.get(players.doc(playerEmail))).data();
    const own = player?.activeSpecialOperationParty;
    if (!own) return null;

    const party = own.leaderEmail === playerEmail
      ? own
      : (await t.get(players.doc(own.leaderEmail))).data()?.activeSpecialOperationParty;
    if (!party || party.createdAt !== own.createdAt) return null;

    if (!change(party, player)) return null;
    for (const memberEmail of await getCurrentMembers(t, db, party)) {
      t.update(players.doc(memberEmail), { activeSpecialOperationParty: party });
    }
    return party;
  });
}

function getPartyEmails(party) {
  return [...new Set(Object.values(party.positions || {}).filter(m => m?.email).map(m => m.email))];
}

// Is this player's current character in this party? A crew spot is kept by email, so
// a player who died and started a new character still has the old one's spot. The new
// character isn't part of the party: respawning cleared their copy of it.
function isInParty(player, party) {
  const own = player?.activeSpecialOperationParty;
  return !!own && own.leaderEmail === party.leaderEmail && own.createdAt === party.createdAt;
}

// Is this email's spot from an old character? Then its weapons are gone too, like
// everything else that character owned.
function isOldSpot(player, party, email) {
  return getPartyEmails(party).includes(email) && !isInParty(player, party);
}

// Emails of the members whose copy of the party should be updated.
async function getCurrentMembers(t, db, party) {
  const current = [];
  for (const email of getPartyEmails(party)) {
    const doc = await t.get(db.collection('players').doc(email));
    if (isInParty(doc.data(), party)) current.push(email);
  }
  return current;
}

// Sends the party to every member who is online.
function sendPartyUpdate(party, onlineSockets) {
  for (const member of Object.values(party.positions || {})) {
    if (!member?.displayName) continue;
    const memberSocket = onlineSockets.get(member.displayName);
    if (memberSocket) memberSocket.emit('special-op-party-update', { party });
  }
}

// ==================== LIVE MARKSMANSHIP SYNC FOR PARTY ====================
async function syncPartyMemberMarksmanship(db, playerEmail, newMarksmanship, { onlineSockets }) {
  try {
    const party = await updateParty(db, playerEmail, (p) => {
      const occupant = Object.values(p.positions || {}).find(o => o?.email === playerEmail);
      if (!occupant || occupant.marksmanship === newMarksmanship) return false;
      occupant.marksmanship = newMarksmanship;
      p.overallPower = calculatePartyOverallPower(p);
      return true;
    });
    if (!party) return;

    sendPartyUpdate(party, onlineSockets);
    console.log(`[SPECIAL-OP] Live marksmanship sync for ${playerEmail} → party power now ${party.overallPower}`);
  } catch (e) {
    console.error('[SPECIAL-OP] Marksmanship sync error:', e);
  }
}

// ==================== LIVE TEAM SYNERGY BONUS SYNC ====================
async function syncPartyTeamSynergy(db, leaderEmail, { onlineSockets }) {
  try {
    const party = await updateParty(db, leaderEmail, (p, leaderData) => {
      const oldPower = p.overallPower;
      const oldBonus = p.leaderCrewBonus === true;
      p.leaderCompletedCourses = leaderData.completedCourses || [];
      p.leaderCrewBonus = leaderData.crewLeaderBonus === true;
      p.overallPower = calculatePartyOverallPower(p);
      return p.overallPower !== oldPower || p.leaderCrewBonus !== oldBonus;
    });
    if (!party) return;

    sendPartyUpdate(party, onlineSockets);
    console.log(`[SPECIAL-OP] ✅ Team Synergy applied! ${leaderEmail} → new power: ${party.overallPower}`);
  } catch (e) {
    console.error('[SPECIAL-OP] Team Synergy sync error:', e);
  }
}

// ==================== CANCEL SPECIAL OPERATION ====================
// leaderDied: it is cancelled because the leader died, so tell the crew that instead.
async function handleCancelSpecialOp(db, socket, deps = {}) {
  const { onlineSockets, leaderDied = false } = deps;

  const email = socket.data.email;
  if (!email) return;

  const callerRef = db.collection('players').doc(email);
  let result;

  // One transaction: clear the party from every member and hand every assigned
  // weapon back to whoever supplied it. Running twice can't return a weapon
  // twice, because the second run finds no party.
  try {
    result = await db.runTransaction(async (transaction) => {
      // ---------- Reads ----------
      const callerDoc = await transaction.get(callerRef);
      if (!callerDoc.exists) throw new Error('PLAYER_NOT_FOUND');
      const callerData = callerDoc.data();

      const party = callerData.activeSpecialOperationParty;
      if (!party) throw new Error('NO_ACTIVE_OP');
      if (party.leaderEmail !== email) throw new Error('NOT_LEADER');

      const memberEmails = [...new Set(Object.values(party.positions || {})
        .filter(m => m && m.email)
        .map(m => m.email))];

      const returns = collectWeaponReturns(party, Object.keys(party.positions || {}));

      const docs = new Map([[email, callerDoc]]);
      for (const playerEmail of new Set([...memberEmails, ...returns.keys()])) {
        if (docs.has(playerEmail)) continue;
        docs.set(playerEmail, await transaction.get(db.collection('players').doc(playerEmail)));
      }

      // ---------- Writes ----------
      const changed = new Map(); // email -> fresh data, for players who got a weapon back
      for (const [playerEmail, doc] of docs) {
        if (!doc.exists || isOldSpot(doc.data(), party, playerEmail)) continue;
        const update = {};
        if (memberEmails.includes(playerEmail)) {
          update.activeSpecialOperation = null;
          update.activeSpecialOperationParty = admin.firestore.FieldValue.delete();
        }
        if (returns.has(playerEmail)) {
          const data = doc.data();
          const inventory = Array.isArray(data.inventory) ? data.inventory : [];
          update.inventory = inventory.concat(returns.get(playerEmail));
          const fresh = { ...data, ...update };
          delete fresh.activeSpecialOperationParty;
          if (memberEmails.includes(playerEmail)) fresh.activeSpecialOperationParty = null;
          changed.set(playerEmail, fresh);
        }
        if (Object.keys(update).length) transaction.update(doc.ref || db.collection('players').doc(playerEmail), update);
      }

      return { party, callerData, memberEmails, changed, returnedCount: [...returns.values()].reduce((n, w) => n + w.length, 0) };
    });
  } catch (err) {
    if (err.message === 'NOT_LEADER') {
      socket.emit('error', { message: '❌ Only the Operation Leader can cancel this special operation.' });
      console.log(`[SPECIAL-OP] Non-leader ${socket.data.displayName || email} tried to cancel — blocked`);
    } else if (err.message !== 'PLAYER_NOT_FOUND' && err.message !== 'NO_ACTIVE_OP') {
      console.error('[SPECIAL-OP] Cancel failed:', err);
      socket.emit('error', { message: 'Could not cancel the operation. Please try again.' });
    }
    return;
  }

  const { party, callerData, memberEmails, changed, returnedCount } = result;
  // A dead player's name is already cleared from their data
  const leaderName = callerData.displayName || (leaderDied && socket.data.displayName) || 'The leader';
  const cancelText = leaderDied
    ? `${leaderName} was killed, so the operation is cancelled.`
    : `${leaderName} has cancelled the operation.`;

  if (onlineSockets) {
    // Cancellation message + cleared party UI for every online member.
    Object.values(party.positions || {}).forEach((member) => {
      if (!member?.displayName) return;
      const memberSocket = onlineSockets.get(member.displayName);
      if (!memberSocket) return;
      if (!(leaderDied && member.email === email)) {
        memberSocket.emit('private-message', {
          from: leaderName,
          msg: cancelText,
          id: `cancel-${Date.now()}`,
          isSystemCancel: true
        });
      }
      if (!changed.has(member.email)) {
        memberSocket.emit('update-stats', {
          activeSpecialOperation: null,
          activeSpecialOperationParty: null
        });
      }
      memberSocket.emit('special-op-party-update', { party: null });
    });

    // Full fresh stats for everyone who got a weapon back.
    for (const fresh of changed.values()) {
      const ownerSocket = onlineSockets.get(fresh.displayName);
      if (ownerSocket) ownerSocket.emit('update-stats', prepareForClient(fresh));
    }
  }

  console.log(`[SPECIAL-OP] ${leaderName} cancelled "${party.operation || 'operation'}" — cleared ${memberEmails.length} members, returned ${returnedCount} weapon(s)`);
}

// Weapons assigned to the given positions, grouped by who gets them back:
// whoever supplied them (older parties without suppliedBy fall back to the leader).
// Returns Map(email -> [weapon, ...]) with suppliedBy stripped off.
function collectWeaponReturns(party, positionNames) {
  const returns = new Map();
  for (const position of positionNames) {
    const weapon = party?.positions?.[position]?.weapon;
    if (!weapon) continue;
    const { suppliedBy, ...returned } = weapon;
    const ownerEmail = suppliedBy || party.leaderEmail;
    if (!ownerEmail) continue;
    if (!returns.has(ownerEmail)) returns.set(ownerEmail, []);
    returns.get(ownerEmail).push(returned);
  }
  return returns;
}

// ==================== ASSIGN SPECIAL-OP WEAPON (UPDATED - STORES WEAPON IN PARTY) ====================
async function handleAssignSpecialWeapon(db, socket, data, { onlineSockets }) {
  const email = socket.data.email;
  if (!email || !data?.weapon || !data?.position) {
    socket.emit('error', { message: 'Invalid special weapon assignment.' });
    return;
  }

  // Everything in one transaction, so it can't put back an item that is moved, or an
  // operation that is cancelled, at the same moment.
  const docRef = db.collection('players').doc(email);
  const assigned = await db.runTransaction(async (t) => {
    const doc = await t.get(docRef);
    if (!doc.exists) return null;

    const p = doc.data();
    const refuse = (message) => ({ refused: message });
    if (!p.activeSpecialOperationParty) return refuse('You are not in a special operation.');

    const party = p.activeSpecialOperationParty;
    const position = data.position;

    // Only the Operation Leader arms the crew (the app only lets the leader tap
    // positions; this enforces it for anyone sending the event directly).
    if (party.leaderEmail !== email) {
      console.log(`[SPECIAL-OP] Non-leader ${p.displayName || email} tried to assign a weapon — blocked`);
      return refuse('❌ Only the Operation Leader can assign weapons.');
    }

    // Check position actually exists and is occupied by someone (including self)
    if (!party.positions[position]) return refuse('Invalid position.');

    // Find and remove weapon from inventory
    const weaponToAssign = data.weapon;
    const isWanted = (i) =>
      i.name === weaponToAssign.name &&
      i.type === 'weapon' &&
      i.power === weaponToAssign.power;
    const index = p.inventory.findIndex(i => isWanted(i) && !isItemFrozen(i));

    if (index === -1) {
      return refuse(p.inventory.some(isWanted)
        ? 'You cannot use a weapon stolen from a recent crime yet.'
        : 'Weapon not found in inventory.');
    }

    // === MOVE WEAPON TO PARTY ===
    const removedWeapon = p.inventory.splice(index, 1)[0];

    // ==================== RETURN OLD WEAPON TO ITS OWNER ====================
    // The replaced weapon goes back to whoever supplied it (older parties without
    // suppliedBy fall back to the leader), never to whoever replaced it.
    const existingWeapon = party.positions[position].weapon;
    let returnToOtherPlayer = null; // { ownerEmail, weapon } when the owner isn't the leader
    if (existingWeapon) {
      const { suppliedBy, ...returnedWeapon } = existingWeapon;
      const ownerEmail = suppliedBy || email;
      if (ownerEmail === email) {
        p.inventory.push(returnedWeapon);
        console.log(`[SPECIAL-OP] Returned old weapon "${existingWeapon.name}" to ${p.displayName}'s inventory`);
      } else {
        returnToOtherPlayer = { ownerEmail, weapon: returnedWeapon };
      }
    }
    // =====================================================================

    // Store full weapon object inside the position, remembering who supplied it
    // so it can be handed back after the operation is executed.
    party.positions[position].weapon = { ...removedWeapon, suppliedBy: email };

    party.overallPower = calculatePartyOverallPower(party);

    // Everything this changes, per player
    const updates = new Map((await getCurrentMembers(t, db, party)).map(e => [e, { activeSpecialOperationParty: party }]));
    updates.set(email, { activeSpecialOperationParty: party, inventory: p.inventory });

    // Hand a replaced weapon back to its owner when that's someone else.
    let owner = null; // their new data, if they got a weapon back
    if (returnToOtherPlayer) {
      const { ownerEmail, weapon } = returnToOtherPlayer;
      const ownerDoc = await t.get(db.collection('players').doc(ownerEmail));
      if (ownerDoc.exists && !isOldSpot(ownerDoc.data(), party, ownerEmail)) {
        const data = ownerDoc.data();
        const inventory = (Array.isArray(data.inventory) ? data.inventory : []).concat([weapon]);
        updates.set(ownerEmail, { ...updates.get(ownerEmail), inventory });
        owner = { ...data, ...updates.get(ownerEmail) };
        console.log(`[SPECIAL-OP] Returned old weapon "${weapon.name}" to its owner ${ownerEmail}`);
      }
    }

    for (const [playerEmail, update] of updates) {
      t.update(db.collection('players').doc(playerEmail), update);
    }
    return { p, party, position, removedWeapon, owner };
  });
  if (!assigned) return;
  if (assigned.refused) {
    socket.emit('error', { message: assigned.refused });
    return;
  }
  const { p, party, position, removedWeapon, owner } = assigned;

  const ownerSocket = owner && onlineSockets.get(owner.displayName);
  if (ownerSocket) ownerSocket.emit('update-stats', prepareForClient(owner));

  sendPartyUpdate(party, onlineSockets);
  socket.emit('update-stats', prepareForClient(p));

  console.log(`[SPECIAL-OP] ${p.displayName} assigned ${removedWeapon.name} to ${position}`);
}

// ==================== LIVE RANK SYNC FOR SPECIAL OPS PARTY ====================
async function syncPartyMemberRank(db, playerEmail, newRank, { onlineSockets }) {
  try {
    const party = await updateParty(db, playerEmail, (p) => {
      const occupant = Object.values(p.positions || {}).find(o => o?.email === playerEmail);
      if (!occupant || occupant.rank === newRank) return false;
      occupant.rank = newRank;
      return true;
    });
    if (!party) return;

    sendPartyUpdate(party, onlineSockets);
    console.log(`[SPECIAL-OP] Rank sync: ${playerEmail} → ${newRank}`);
  } catch (e) {
    console.error('[SPECIAL-OP] Rank sync error:', e);
  }
}

// ==================== LEAVE SPECIAL OPERATION (Non-leader only) ====================
async function handleLeaveSpecialOp(db, socket, deps = {}) {
  const { onlineSockets } = deps;
  const email = socket.data.email;
  const displayName = socket.data.displayName || 'A player';

  if (!email) return;

  const leaverRef = db.collection('players').doc(email);
  let result;

  // One transaction: remove the leaver from every member's copy of the party
  // and hand the weapon at their position back to whoever supplied it. The
  // leader's copy (the one Execute and Cancel use) loses the weapon in the same
  // write, so it can never be returned twice.
  try {
    result = await db.runTransaction(async (transaction) => {
      // ---------- Reads ----------
      const leaverDoc = await transaction.get(leaverRef);
      if (!leaverDoc.exists) throw new Error('PLAYER_NOT_FOUND');
      const leaverParty = leaverDoc.data().activeSpecialOperationParty;
      if (!leaverParty) throw new Error('NO_ACTIVE_OP');
      if (leaverParty.leaderEmail === email) throw new Error('IS_LEADER');

      // The leader's copy is the authoritative one.
      const leaderRef = db.collection('players').doc(leaverParty.leaderEmail);
      const leaderDoc = await transaction.get(leaderRef);
      const leaderParty = leaderDoc.exists ? leaderDoc.data().activeSpecialOperationParty : null;
      const party = isInParty(leaderDoc.data(), leaverParty)
        ? leaderParty
        : leaverParty;

      let positionToRemove = null;
      for (const [pos, occupant] of Object.entries(party.positions || {})) {
        if (occupant && occupant.email === email) { positionToRemove = pos; break; }
      }

      const returns = positionToRemove ? collectWeaponReturns(party, [positionToRemove]) : new Map();
      if (positionToRemove) party.positions[positionToRemove] = null;
      party.overallPower = calculatePartyOverallPower(party);

      const remainingEmails = [...new Set(Object.values(party.positions || {})
        .filter(m => m && m.email)
        .map(m => m.email))];

      const docs = new Map([[email, leaverDoc], [leaverParty.leaderEmail, leaderDoc]]);
      for (const playerEmail of new Set([...remainingEmails, ...returns.keys()])) {
        if (docs.has(playerEmail)) continue;
        docs.set(playerEmail, await transaction.get(db.collection('players').doc(playerEmail)));
      }

      // ---------- Writes ----------
      const changed = new Map(); // email -> fresh data, for players who got a weapon back
      for (const [playerEmail, doc] of docs) {
        if (!doc.exists || isOldSpot(doc.data(), party, playerEmail)) continue;
        const data = doc.data();
        const update = {};
        if (playerEmail === email) {
          update.activeSpecialOperation = admin.firestore.FieldValue.delete();
          update.activeSpecialOperationParty = admin.firestore.FieldValue.delete();
        } else if (remainingEmails.includes(playerEmail)) {
          update.activeSpecialOperationParty = party;
        }
        if (returns.has(playerEmail)) {
          const inventory = Array.isArray(data.inventory) ? data.inventory : [];
          update.inventory = inventory.concat(returns.get(playerEmail));
          const fresh = { ...data, inventory: update.inventory };
          if (playerEmail === email) {
            fresh.activeSpecialOperation = null;
            fresh.activeSpecialOperationParty = null;
          } else if (update.activeSpecialOperationParty) {
            fresh.activeSpecialOperationParty = party;
          }
          changed.set(playerEmail, fresh);
        }
        if (Object.keys(update).length) transaction.update(db.collection('players').doc(playerEmail), update);
      }

      return { party, positionToRemove, changed, returnedCount: [...returns.values()].reduce((n, w) => n + w.length, 0) };
    });
  } catch (err) {
    if (err.message === 'NO_ACTIVE_OP') {
      socket.emit('error', { message: 'You are not in any special operation.' });
    } else if (err.message === 'IS_LEADER') {
      socket.emit('error', { message: '❌ Leaders must use "Cancel Operation".' });
    } else if (err.message !== 'PLAYER_NOT_FOUND') {
      console.error('[SPECIAL-OP] Leave failed:', err);
      socket.emit('error', { message: 'Could not leave the operation. Please try again.' });
    }
    return;
  }

  const { party, positionToRemove, changed, returnedCount } = result;

  if (onlineSockets) {
    // Updated party for everyone still in it.
    Object.values(party.positions || {}).forEach((member) => {
      if (!member?.displayName) return;
      const memberSocket = onlineSockets.get(member.displayName);
      if (memberSocket) memberSocket.emit('special-op-party-update', { party });
    });

    // Full fresh stats for anyone who got a weapon back (other than the leaver,
    // who is handled below).
    for (const [playerEmail, fresh] of changed) {
      if (playerEmail === email) continue;
      const ownerSocket = onlineSockets.get(fresh.displayName);
      if (ownerSocket) ownerSocket.emit('update-stats', prepareForClient(fresh));
    }
  }

  // Clear UI for the player who just left
  socket.emit('special-op-party-update', { party: null });
  socket.emit('update-stats', changed.has(email)
    ? prepareForClient(changed.get(email))
    : { activeSpecialOperation: null, activeSpecialOperationParty: null });

  console.log(`[SPECIAL-OP] ${displayName} left the operation (removed from ${positionToRemove || 'no position'}) — returned ${returnedCount} weapon(s)`);
}

// Call when a player has died. A leader's operation is cancelled, so the crew can join
// another one. Anyone else leaves the crew, so the leader can invite someone to their
// spot; a weapon the leader gave them goes back to the leader.
// Does nothing if they aren't in a special op.
async function leaveSpecialOpOnDeath(db, email, displayName, io) {
  const sockets = [...(io?.sockets?.sockets?.values() || [])];
  const onlineSockets = new Map(sockets.filter(s => s.data?.displayName).map(s => [s.data.displayName, s]));
  const own = sockets.find(s => s.data?.email === email);
  const deadPlayer = {
    data: { email, displayName },
    // They didn't ask for this, so don't show them why it wasn't possible
    emit: (event, data) => { if (event !== 'error') own?.emit(event, data); },
  };
  const party = (await db.collection('players').doc(email).get()).data()?.activeSpecialOperationParty;
  if (!party) return;
  if (party.leaderEmail === email) await handleCancelSpecialOp(db, deadPlayer, { onlineSockets, leaderDied: true });
  else await handleLeaveSpecialOp(db, deadPlayer, { onlineSockets });
}

// ==================== SPECIAL OP SUCCESS CHANCES ====================
// Step tables: a crew whose power is below minPower[i] gets chances[i];
// a crew at or above the last minPower gets the final (top-tier) chance.
const SPECIAL_OP_SUCCESS_TIERS = {
  "Raid cartel supply line": {
    minPower: [600, 900, 1200, 1500, 1800, 2100],
    chances:  [42,  55,  70,   82,   92,   95,   100]
  },
  "Bank Heist": {
    minPower: [1000, 1400, 1800, 2200, 2600, 3000, 3400],
    chances:  [36,   56,   67,   78,   88,   92,   95,   97]
  },
  "Siege military base": {
    minPower: [1600, 2100, 2600, 3100, 3600, 4100, 4600],
    chances:  [25,   55,   70,   80,   85,   90,   92,   94]
  }
};

// Returns the success chance (0-100) for a crew of the given power.
function getSpecialOpSuccessChance(operation, overallPower) {
  const tiers = SPECIAL_OP_SUCCESS_TIERS[operation];
  if (!tiers) return 0;
  const power = Number(overallPower) || 0;
  let tier = 0;
  while (tier < tiers.minPower.length && power >= tiers.minPower[tier]) tier++;
  return tiers.chances[tier];
}

// ==================== SPECIAL OP WEAPON LOOT ====================
// On a successful op, a 1-100 dice decides how many crew members steal a gun.
// The tier is the highest one whose minPower the crew reaches (crews above the
// last tier use the last tier; crews below the first get no guns).
// Dice below oneAt: no guns. oneAt or more: 1 gun. twoAt or more: 2 guns.
// threeAt or more: 3 guns. fourAt or more (optional): 4 guns.
// The count is capped at the crew size.
//
// Each stolen item then rolls its own type from weaponOdds (highest tier whose
// minPower the crew reaches). The numbers are shares, not strict percentages:
// an item's chance is its number divided by the total of its row, so a row
// that adds up to 100 reads directly as percentages. Items can be weapons
// (weapons.js) or gear such as boots (armor.js). A crew below the first
// weaponOdds tier always gets defaultWeapon.
//
// HOW TO TUNE: change the numbers in a row. To make the Solomon Mission 4D
// rarer or more common, lower or raise its number and take the difference
// from (or give it to) the guns in that row so the row still adds up to 100.
// ==================== SPECIAL OP EXPERIENCE ====================
// Experience every crew member gets when the op succeeds (nothing on failure).
// Ops not listed here give no experience.
const SPECIAL_OP_XP_REWARD = {
  "Raid cartel supply line": 400,
  "Bank Heist": 550
};

// ==================== SPECIAL OP MONEY ====================
// Cash stolen when the op succeeds (nothing on failure): a random total between
// min and max (inclusive), split equally between the crew. The total is rounded
// down to a multiple of the crew size so every member gets the same amount.
// Ops not listed here give no money.
const SPECIAL_OP_MONEY_REWARD = {
  "Raid cartel supply line": { min: 900, max: 1500 },
  "Bank Heist": { min: 2400, max: 4000 }
};

// Rolls the cash for a successful op. Returns { total, share } or null.
function rollSpecialOpMoney(operation, crewSize) {
  const range = SPECIAL_OP_MONEY_REWARD[operation];
  if (!range || !(crewSize > 0)) return null;
  const rolled = range.min + Math.floor(Math.random() * (range.max - range.min + 1));
  const share = Math.floor(rolled / crewSize);
  if (share <= 0) return null;
  return { total: share * crewSize, share };
}

// ==================== SPECIAL OP BROKEN BONES ====================
// Chance (0-1) that each crew member breaks a bone when the op is executed,
// whether it succeeds or fails. Players with HIGH_STRENGTH or more strength
// use the highStrength chance. Players who already have a broken bone are
// not rolled again. Ops not listed here never break bones.
const SPECIAL_OP_HIGH_STRENGTH = 20;
const SPECIAL_OP_BROKEN_BONE_CHANCE = {
  "Raid cartel supply line": { normal: 0.18, highStrength: 0.15 },
  "Bank Heist": { normal: 0.22, highStrength: 0.18 }
};

// ==================== SPECIAL OP DAMAGE ====================
// Damage (min-max, inclusive) each crew member rolls when the op is executed,
// whether it succeeds or fails. Each player rolls separately. The total defense
// of their headwear, armor and footwear is taken off the roll (never below 0),
// the same as in regular ops. A player whose health reaches 0 dies, the same as
// in regular ops. Ops not listed here deal no damage.
// footwearMin: equipped footwear (by name) that lowers the bottom of the range.
const SPECIAL_OP_DAMAGE = {
  "Raid cartel supply line": { min: 65, max: 99, footwearMin: { 'Apex Recon': 58 } },
  "Bank Heist": { min: 70, max: 99, footwearMin: { 'Apex Recon': 65 } }
};

const SPECIAL_OP_WEAPON_LOOT = {
  "Raid cartel supply line": {
    defaultWeapon: 'M16A4', // 1550-1599
    weaponOdds: [
      { minPower: 0,    weapons: [['M16A4', 80],    ['Solomon Mission 4D', 20]] },                                         // 1550-1599
      { minPower: 1600, weapons: [['M16A4', 58],  ['XM7', 17],    ['Remington SPC', 8], ['Solomon Mission 4D', 17]] }, // 1600-1799
      { minPower: 1800, weapons: [['M16A4', 41],  ['XM7', 25],  ['Remington SPC', 19],  ['Solomon Mission 4D', 15]] }, // 1800-1949
      { minPower: 1950, weapons: [['M16A4', 30], ['XM7', 33], ['Remington SPC', 27], ['Solomon Mission 4D', 10]] }  // 1950 and above
    ],
    tiers: [
      { minPower: 1550, oneAt: 60, twoAt: 80, threeAt: 90 }, // 1550-1749
      { minPower: 1750, oneAt: 50, twoAt: 70, threeAt: 85 }, // 1750-1799
      { minPower: 1800, oneAt: 40, twoAt: 55, threeAt: 80 }, // 1800-1849
      { minPower: 1850, oneAt: 30, twoAt: 50, threeAt: 75 }, // 1850-1899
      { minPower: 1900, oneAt: 20, twoAt: 40, threeAt: 65 }  // 1900-1949 (and above)
    ]
  },
  "Bank Heist": {
    defaultWeapon: 'M16A4',
    weaponOdds: [
      { minPower: 2400, weapons: [['M16A4', 38], ['XM7', 25], ['Remington SPC', 15], ['M24 Sniper', 5],  ['Ops-Core RF1 Helmet', 17]] }, // 2400-2599
      { minPower: 2600, weapons: [['M16A4', 30], ['XM7', 27], ['Remington SPC', 20], ['M24 Sniper', 8],  ['Ops-Core RF1 Helmet', 15]] }, // 2600-2799
      { minPower: 2800, weapons: [['M16A4', 22], ['XM7', 27], ['Remington SPC', 24], ['M24 Sniper', 12], ['Ops-Core RF1 Helmet', 15]] }, // 2800-2999
      { minPower: 3000, weapons: [['M16A4', 12], ['XM7', 26], ['Remington SPC', 28], ['M24 Sniper', 19], ['Ops-Core RF1 Helmet', 15]] }  // 3000 and above
    ],
    tiers: [
      { minPower: 2400, oneAt: 60, twoAt: 80, threeAt: 90, fourAt: 97 }, // 2400-2599
      { minPower: 2600, oneAt: 45, twoAt: 65, threeAt: 82, fourAt: 94 }, // 2600-2799
      { minPower: 2800, oneAt: 35, twoAt: 55, threeAt: 75, fourAt: 90 }, // 2800-2999
      { minPower: 3000, oneAt: 25, twoAt: 45, threeAt: 65, fourAt: 85 }  // 3000 and above
    ]
  }
};

// Total defense of a player's worn gear (headwear + armor + footwear), the
// same sum regular ops use to reduce damage.
function getTotalDefense(playerData) {
  return (Number(playerData?.headwear?.defense) || 0)
    + (Number(playerData?.armor?.defense) || 0)
    + (Number(playerData?.footwear?.defense) || 0);
}

// Rolls the loot dice. Returns { roll, count } or null when the op has no
// weapon loot or the crew is below the first tier.
function rollSpecialOpWeaponLoot(operation, overallPower, crewSize) {
  const loot = SPECIAL_OP_WEAPON_LOOT[operation];
  if (!loot) return null;

  const power = Number(overallPower) || 0;
  let tier = null;
  for (const t of loot.tiers) if (power >= t.minPower) tier = t;
  if (!tier) return null;

  const roll = Math.floor(Math.random() * 100) + 1; // 1-100
  let count = 0;
  if (tier.fourAt != null && roll >= tier.fourAt) count = 4;
  else if (roll >= tier.threeAt) count = 3;
  else if (roll >= tier.twoAt) count = 2;
  else if (roll >= tier.oneAt) count = 1;

  return { roll, count: Math.min(count, crewSize) };
}

// Picks which item one crew member steals, based on crew power.
// Returns the weapon or gear template (or null if the name is in neither list).
function pickSpecialOpLootWeapon(operation, overallPower) {
  const loot = SPECIAL_OP_WEAPON_LOOT[operation];
  if (!loot) return null;

  const power = Number(overallPower) || 0;
  let oddsTier = null;
  for (const t of loot.weaponOdds || []) if (power >= t.minPower) oddsTier = t;

  let name = loot.defaultWeapon;
  if (oddsTier) {
    const total = oddsTier.weapons.reduce((sum, [, pct]) => sum + pct, 0);
    let r = Math.random() * total;
    for (const [weaponName, pct] of oddsTier.weapons) {
      if (r < pct) { name = weaponName; break; }
      r -= pct;
    }
  }

  return weaponTemplates.find(w => w.name === name)
    || armorTemplates.find(a => a.name === name)
    || null;
}

// Picks `count` different crew members at random (Fisher-Yates shuffle).
function pickRandomMembers(members, count) {
  const shuffled = [...members];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled.slice(0, count);
}

// ==================== EXECUTE SPECIAL OPERATION ====================
// Rolls success from crew power. On success, rolls weapon loot and gives the
// stolen guns to random crew members. Experience, broken bones and damage
// (which can kill) come from the SPECIAL_OP_* tables above. No money yet.
// Assigned weapons go back to whoever supplied them, and the party is cleared
// for every member.
async function handleExecuteSpecialOp(db, socket, { onlineSockets, io = null, removeFromOnlineList = null }) {
  const email = socket.data.email;
  if (!email) return;

  const leaderRef = db.collection('players').doc(email);
  let result;

  try {
    result = await db.runTransaction(async (transaction) => {
      // ---------- Reads ----------
      const leaderDoc = await transaction.get(leaderRef);
      if (!leaderDoc.exists) throw new Error('PLAYER_NOT_FOUND');
      const leaderData = leaderDoc.data();
      if (leaderData.dead) throw new Error('DEAD');

      const party = leaderData.activeSpecialOperationParty;
      if (!party) throw new Error('NO_ACTIVE_OP');
      if (party.leaderEmail !== email) throw new Error('NOT_LEADER');

      const config = specialOperationConfigs[party.operation];
      if (!config) throw new Error('UNKNOWN_OP');

      // Server-authoritative rule: every position must be filled.
      const allFilled = config.positions.every(pos => party.positions?.[pos]?.email);
      if (!allFilled) throw new Error('CREW_INCOMPLETE');

      // Recalculate power at the moment of execution using fresh synergy data.
      party.leaderCompletedCourses = leaderData.completedCourses || [];
      party.leaderCrewBonus = leaderData.crewLeaderBonus === true;
      const overallPower = calculatePartyOverallPower(party);
      const successChance = getSpecialOpSuccessChance(party.operation, overallPower);
      const success = Math.random() * 100 < successChance;

      // Everything each player gets added to their inventory: assigned weapons
      // go back to whoever supplied them (older parties fall back to the leader),
      // plus any guns stolen on a successful op.
      const inventoryAdds = new Map();
      const addToInventory = (playerEmail, item) => {
        if (!inventoryAdds.has(playerEmail)) inventoryAdds.set(playerEmail, []);
        inventoryAdds.get(playerEmail).push(item);
      };

      for (const occupant of Object.values(party.positions)) {
        if (!occupant?.weapon) continue;
        const { suppliedBy, ...weapon } = occupant.weapon;
        addToInventory(suppliedBy || email, weapon);
      }

      // Unique crew members (email + name), in position order.
      const crew = [];
      for (const occupant of Object.values(party.positions)) {
        if (occupant?.email && !crew.some(c => c.email === occupant.email)) {
          crew.push({ email: occupant.email, displayName: occupant.displayName || 'Unknown' });
        }
      }

      // Crew who died just before the op started, so their spot isn't free yet, earn nothing.
      // The same goes for a new character they started since.
      const otherDocs = new Map();
      for (const { email: crewEmail } of crew) {
        if (crewEmail === email) continue;
        const ref = db.collection('players').doc(crewEmail);
        otherDocs.set(crewEmail, { ref, doc: await transaction.get(ref) });
      }
      const livingCrew = crew.filter(({ email: crewEmail }) => {
        if (crewEmail === email) return true;
        const player = otherDocs.get(crewEmail).doc.data();
        return !player?.dead && isInParty(player, party);
      });

      // ---------- Weapon loot (successful ops only) ----------
      let loot = null;
      if (success) {
        const rolled = rollSpecialOpWeaponLoot(party.operation, overallPower, livingCrew.length);
        if (rolled) {
          const winners = pickRandomMembers(livingCrew, rolled.count);
          const items = [];
          for (const winner of winners) {
            // Each winner rolls their own gun type.
            const weapon = pickSpecialOpLootWeapon(party.operation, overallPower);
            if (!weapon) continue;
            // Gear (boots etc.) gets full Armor Health, the same as when bought.
            const isGear = armorTemplates.some(a => a.name === weapon.name);
            const item = isGear
              ? { ...weapon, value: weapon.cost || 0, armorHealth: MAX_ARMOR_HEALTH }
              : { ...weapon, value: weapon.cost || 0 };
            addToInventory(winner.email, item);
            items.push({ recipient: winner.displayName, weapon: { name: weapon.name, power: weapon.power ?? null, defense: weapon.defense ?? null } });
          }
          loot = { roll: rolled.roll, items };
        }
      }

      // Experience for every crew member on a successful op.
      const xpReward = success ? (SPECIAL_OP_XP_REWARD[party.operation] || 0) : 0;

      // Cash for a successful op, split equally between the crew.
      const money = success ? rollSpecialOpMoney(party.operation, crew.length) : null;
      const moneyShare = money ? money.share : 0;
      const moneyDescription = `Special Operation: ${party.operation} (crew share)`;
      const logMoney = (ref, balanceAfter) => {
        transaction.set(ref.collection('transactions').doc(), {
          amount: moneyShare,
          description: moneyDescription,
          balanceAfter: Math.round(balanceAfter),
          timestamp: admin.firestore.FieldValue.serverTimestamp()
        });
      };

      // Broken bone chance for every crew member (success or failure).
      const boneOdds = SPECIAL_OP_BROKEN_BONE_CHANCE[party.operation] || null;
      const brokenBones = []; // display names of crew who broke a bone
      const rollBrokenBone = (playerData, displayName) => {
        if (!boneOdds || playerData.hasBrokenBone) return false;
        const highStrength = (Number(playerData.strength) || 0) >= SPECIAL_OP_HIGH_STRENGTH;
        const chance = highStrength ? boneOdds.highStrength : boneOdds.normal;
        if (!(chance > 0) || Math.random() >= chance) return false;
        brokenBones.push(displayName);
        return true;
      };

      // Damage for every crew member (success or failure). Returns true if the
      // player died; their doc is then marked dead like in regular ops.
      const damageRange = SPECIAL_OP_DAMAGE[party.operation] || null;
      const damageTaken = []; // { name, damage, died } per crew member
      const deaths = [];      // { email, displayName } of crew who died
      const armorDestroyed = []; // { name, item } per worn piece that ran out of Armor Health
      const applyDamage = (playerData, playerEmail, displayName) => {
        if (!damageRange || playerData.dead) return false;
        const footwearName = playerData.footwear?.name;
        const min = damageRange.footwearMin?.[footwearName] ?? damageRange.min;
        const rawDamage = min + Math.floor(Math.random() * (damageRange.max - min + 1));
        const defense = getTotalDefense(playerData);
        const damage = Math.max(0, rawDamage - defense);
        for (const item of wearArmor(playerData)) armorDestroyed.push({ name: displayName, item });
        const healthBefore = Number.isFinite(Number(playerData.health)) ? Math.max(0, Number(playerData.health)) : 100;
        const died = healthBefore - damage <= 0;
        if (died) {
          playerData.health = 0;
          playerData.dead = true;
          playerData.displayName = null;
          playerData.displayNameLower = null;
          deaths.push({ email: playerEmail, displayName });
        } else {
          playerData.health = Math.min(healthBefore - damage, playerData.maxHealth || 100);
        }
        damageTaken.push({ name: displayName, damage, rawDamage, defense, died });
        return died;
      };

      // The crew was read above. Read anyone else who gets a weapon back,
      // before any writes.
      for (const playerEmail of inventoryAdds.keys()) {
        if (playerEmail === email || otherDocs.has(playerEmail)) continue;
        const ref = db.collection('players').doc(playerEmail);
        otherDocs.set(playerEmail, { ref, doc: await transaction.get(ref) });
      }

      // ---------- Writes ----------
      // Every crew member goes on cooldown, whether the op succeeded or failed.
      const cooldownUntil = Date.now() + SPECIAL_OP_COOLDOWN_MS;

      const leaderInventory = Array.isArray(leaderData.inventory) ? leaderData.inventory : [];
      leaderData.inventory = leaderInventory.concat(inventoryAdds.get(email) || []);
      leaderData.activeSpecialOperation = null;
      leaderData.specialOpCooldownUntil = cooldownUntil;
      leaderData.specialOpCooldownAdUsed = false; // new cooldown, new ad allowed
      delete leaderData.activeSpecialOperationParty;
      if (xpReward > 0) await addExperienceAndGrantPoints(leaderRef, leaderData, xpReward);
      if (moneyShare > 0 && crew.some(c => c.email === email)) {
        leaderData.balance = (Number(leaderData.balance) || 0) + moneyShare;
        logMoney(leaderRef, leaderData.balance);
      }
      // Successful special ops are counted for the Marauders achievement.
      if (success && crew.some(c => c.email === email)) {
        leaderData.specialOpsCompleted = (leaderData.specialOpsCompleted || 0) + 1;
      }
      if (crew.some(c => c.email === email)) {
        const leaderName = crew.find(c => c.email === email).displayName;
        // A player who dies doesn't also roll for a broken bone.
        const leaderDied = applyDamage(leaderData, email, leaderName);
        if (!leaderDied && rollBrokenBone(leaderData, leaderName)) leaderData.hasBrokenBone = true;
      }
      transaction.set(leaderRef, leaderData);

      // One update per other player: clear the op for crew members, add items.
      const crewEmails = new Set(crew.map(c => c.email));
      const livingEmails = new Set(livingCrew.map(c => c.email));
      const otherEmails = new Set([...crewEmails, ...otherDocs.keys()]);
      otherEmails.delete(email);

      for (const playerEmail of otherEmails) {
        if (isOldSpot(otherDocs.get(playerEmail).doc.data(), party, playerEmail)) continue;
        const update = {};
        if (crewEmails.has(playerEmail)) {
          update.activeSpecialOperation = null;
          update.activeSpecialOperationParty = admin.firestore.FieldValue.delete();
          update.specialOpCooldownUntil = cooldownUntil;
          update.specialOpCooldownAdUsed = false;
        }
        const entry = otherDocs.get(playerEmail);
        if (entry) {
          if (!entry.doc.exists) continue;
          const data = entry.doc.data();
          if (inventoryAdds.has(playerEmail)) {
            const inv = Array.isArray(data.inventory) ? data.inventory : [];
            update.inventory = inv.concat(inventoryAdds.get(playerEmail));
          }
          if (xpReward > 0 && livingEmails.has(playerEmail)) {
            const pointsBefore = data.unallocatedAttributePoints;
            await addExperienceAndGrantPoints(entry.ref, data, xpReward);
            update.experience = data.experience;
            update.rank = data.rank;
            if (data.unallocatedAttributePoints !== pointsBefore) {
              update.unallocatedAttributePoints = data.unallocatedAttributePoints;
            }
          }
          if (success && livingEmails.has(playerEmail)) {
            update.specialOpsCompleted = (data.specialOpsCompleted || 0) + 1;
          }
          if (moneyShare > 0 && livingEmails.has(playerEmail)) {
            update.balance = (Number(data.balance) || 0) + moneyShare;
            logMoney(entry.ref, update.balance);
          }
          if (livingEmails.has(playerEmail)) {
            const name = crew.find(c => c.email === playerEmail).displayName;
            const died = applyDamage(data, playerEmail, name);
            if (damageRange && data.health !== undefined) update.health = data.health;
            if (damageRange) {
              update.headwear = data.headwear || null;
              update.armor = data.armor || null;
              update.footwear = data.footwear || null;
              update.defense = data.defense || 0;
            }
            if (died) {
              update.dead = true;
              update.displayName = null;
              update.displayNameLower = null;
            } else if (rollBrokenBone(data, name)) {
              update.hasBrokenBone = true;
            }
          }
        }
        transaction.update(db.collection('players').doc(playerEmail), update);
      }

      return { party, overallPower, successChance, success, loot, xpReward, money, brokenBones, damageTaken, armorDestroyed, deaths, leaderData, cooldownUntil, refreshEmails: [...otherDocs.keys()] };
    });
  } catch (err) {
    const messages = {
      DEAD: 'You are dead and cannot run a special operation.',
      NO_ACTIVE_OP: 'You are not in a special operation.',
      NOT_LEADER: 'Only the Operation Leader can execute the operation.',
      UNKNOWN_OP: 'Unknown special operation.',
      CREW_INCOMPLETE: 'Every position must be filled before the operation can be executed.'
    };
    if (err.message === 'PLAYER_NOT_FOUND') return;
    if (!messages[err.message]) console.error('[SPECIAL-OP] Execute failed:', err);
    socket.emit('special-op-execute-result', {
      success: false,
      message: messages[err.message] || 'Could not execute the operation. Please try again.'
    });
    return;
  }

  const { party, overallPower, successChance, success, loot, xpReward, money, brokenBones, damageTaken, armorDestroyed, deaths, leaderData, cooldownUntil, refreshEmails } = result;

  // Sockets of crew members, looked up by email before anyone who died is
  // removed from the online list (their displayName is cleared on death).
  const socketsByEmail = new Map();
  for (const member of Object.values(party.positions)) {
    if (!member?.email || !member.displayName) continue;
    const memberSocket = onlineSockets.get(member.displayName);
    if (memberSocket) socketsByEmail.set(member.email, memberSocket);
  }

  const damageText = damageTaken.length
    ? ' 💥 ' + damageTaken.map(d => d.died ? `☠️ ${d.name} was killed` : `${d.name} -${d.damage} HP`).join(', ') + '.'
    : '';

  const payload = {
    success,
    operation: party.operation,
    overallPower,
    successChance,
    // Experience each crew member received (0 on failure).
    xpReward,
    // Cash stolen in total, and each crew member's equal share (0 on failure).
    moneyStolen: money ? money.total : 0,
    moneyShare: money ? money.share : 0,
    // Crew members who broke a bone during this op.
    brokenBones,
    // Damage each crew member took after armor: [{ name, damage, rawDamage, defense, died }].
    damageTaken,
    // Worn armor that ran out of Armor Health: [{ name, item }].
    armorDestroyed,
    // Same for every crew member: who stole which gun.
    lootItems: loot?.items || [],
    lootRoll: loot?.roll ?? null,
    message: (success
      ? `${party.operation} was a success!`
      : `${party.operation} failed. Your crew was forced to retreat.`)
      + damageText
      + (brokenBones.length ? ` 🦴 ${brokenBones.join(', ')} broke a bone.` : '')
      + (armorDestroyed.length ? ` 🛡️ ${armorDestroyed.map(a => `${a.name}'s ${a.item}`).join(', ')} wore out.` : '')
  };

  // Notify every online crew member and clear their party UI.
  for (const member of Object.values(party.positions)) {
    if (!member?.email) continue;
    const memberSocket = socketsByEmail.get(member.email);
    if (!memberSocket) continue;

    memberSocket.emit('special-op-party-update', { party: null });
    if (member.email === party.leaderEmail) {
      memberSocket.emit('update-stats', prepareForClient(leaderData));
    } else if (!refreshEmails.includes(member.email)) {
      memberSocket.emit('update-stats', { activeSpecialOperation: null, activeSpecialOperationParty: null, specialOpCooldownUntil: cooldownUntil, specialOpCooldownAdUsed: false });
    }
    memberSocket.emit('special-op-result', payload);
  }

  // Other players whose doc changed (items, experience, health, bones):
  // send their full, fresh stats.
  const freshData = new Map([[email, leaderData]]);
  for (const playerEmail of refreshEmails) {
    const playerDoc = await db.collection('players').doc(playerEmail).get();
    if (!playerDoc.exists) continue;
    freshData.set(playerEmail, playerDoc.data());
    const playerSocket = socketsByEmail.get(playerEmail) || onlineSockets.get(playerDoc.data().displayName);
    if (playerSocket) playerSocket.emit('update-stats', prepareForClient(playerDoc.data()));
  }

  // Crew members who died: same death handling as regular operations.
  for (const { email: deadEmail, displayName: deadName } of deaths) {
    try {
      if (removeFromOnlineList) removeFromOnlineList(deadName);
      else onlineSockets.delete(deadName);
      const deadData = freshData.get(deadEmail)
        || (await db.collection('players').doc(deadEmail).get()).data();
      await markPlayerAsDead(db, deadData, deadEmail, deadName, io);
      const deadSocket = socketsByEmail.get(deadEmail);
      if (deadSocket) deadSocket.emit('player-died');
      console.log(`[SPECIAL-OP] ${deadName} was killed during "${party.operation}"`);
    } catch (err) {
      console.error(`[SPECIAL-OP] Death handling failed for ${deadName}:`, err);
    }
  }

  const lootText = loot ? ` — loot roll ${loot.roll}: ${loot.items.length ? loot.items.map(i => `${i.weapon.name} to ${i.recipient}`).join(', ') : 'no guns'}` : '';
  const xpText = (xpReward > 0 ? ` — +${xpReward} XP each` : '')
    + (money ? ` — $${money.total} stolen ($${money.share} each)` : '')
    + (brokenBones.length ? ` — broken bones: ${brokenBones.join(', ')}` : '')
    + (damageTaken.length ? ` — damage: ${damageTaken.map(d => `${d.name} ${d.damage}${d.died ? ' (killed)' : ''}`).join(', ')}` : '');
  console.log(`[SPECIAL-OP] ${party.leaderName || email} executed "${party.operation}" — power ${overallPower}, chance ${successChance}%, ${success ? 'SUCCESS' : 'FAILED'}${xpText}${lootText}`);
}

module.exports = {
  specialOperationConfigs,
  SPECIAL_OP_COOLDOWN_MS,
  SPECIAL_OP_AD_REDUCTION_MS,
  getSpecialOpCooldownRemaining,
  formatCooldown,
  reduceCooldownWithAd,
  handleSpecialOpAdStart,
  handleVerifiedSpecialOpAd,
  handleUnverifiedSpecialOpAd,
  getSpecialOpSuccessChance,
  rollSpecialOpMoney,
  rollSpecialOpWeaponLoot,
  pickSpecialOpLootWeapon,
  handleExecuteSpecialOp,
  handleInitiateSpecialOp,
  handleCancelSpecialOp,
  handleAssignSpecialWeapon,
  handleAcceptSpecialOpInvite,
  handleDeclineSpecialOpInvite,
  recordSpecialOpInvite,
  syncPartyMemberRank,
  handleLeaveSpecialOp,
  leaveSpecialOpOnDeath,
  syncPartyMemberMarksmanship,
  syncPartyTeamSynergy
};