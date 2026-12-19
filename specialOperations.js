const admin = require('firebase-admin');
const { getRankTitle, prepareForClient } = require('./utils.js');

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

// Helper to create a fresh party object
function createSpecialOperationParty(operation, email, displayName, experience = 0, photoURL = '', marksmanship = 0, completedCourses = []) {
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
    leaderCompletedCourses: completedCourses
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
    total = Math.round(total * synergyMultiplier);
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

  const cost = 100;
  if ((p.balance || 0) < cost) {
    socket.emit('special-op-initiated', { 
      success: false, 
      message: 'Not enough money to initiate this special operation ($100 required).' 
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
    p.completedCourses || []          // ← THIS IS THE ONLY CHANGE
  );

  // Deduct cost
  await logTransaction(socket, -cost, `Initiated Special Operation: ${data.operation}`, p, docRef);

  p.balance -= cost;
  p.activeSpecialOperation = data.operation;           // backward compatibility
  p.activeSpecialOperationParty = party;               // new full tracking

  await docRef.set(p);
  socket.emit('update-stats', prepareForClient(p));

  socket.emit('special-op-initiated', { 
    success: true, 
    message: `✅ ${data.operation} launched! Crew is now forming.` 
  });

  console.log(`[SPECIAL-OP] ${p.displayName || email} started "${data.operation}" with full party tracking`);
}

// ==================== ACCEPT INVITE HANDLER ====================
async function handleAcceptSpecialOpInvite(db, socket, data, { onlineSockets }) {
  const joinerEmail = socket.data.email;
  const joinerName = socket.data.displayName;
  const { leaderName, position, operation } = data;

  if (!joinerEmail || !leaderName || !position || !operation) {
    socket.emit('special-op-join-result', { success: false, message: 'Invalid invite data.' });
    return;
  }

  // Find leader
  const leaderQuery = await db.collection('players')
    .where('displayName', '==', leaderName)
    .limit(1)
    .get();

  if (leaderQuery.empty) {
    socket.emit('special-op-join-result', { success: false, message: 'Leader no longer online or operation cancelled.' });
    return;
  }

  const leaderDocRef = leaderQuery.docs[0].ref;
  let leaderData = leaderQuery.docs[0].data();

  let party = leaderData.activeSpecialOperationParty;
  if (!party || party.operation !== operation || party.positions[position] != null) {
    socket.emit('special-op-join-result', { success: false, message: 'Position already taken or operation no longer exists.' });
    return;
  }

  // === CRITICAL FIX: Always refresh leader's completed courses ===
  // This guarantees the Team Synergy (2.5%/5%/7.5%) bonus is up-to-date
  // even if the leader finished the course AFTER the party was created.
  party.leaderCompletedCourses = leaderData.completedCourses || [];

  // === Fetch joiner's FULL current data ===
  const joinerDoc = await db.collection('players').doc(joinerEmail).get();
  if (!joinerDoc.exists) {
    socket.emit('special-op-join-result', { success: false, message: 'Your player profile not found.' });
    return;
  }
  const joinerData = joinerDoc.data();

  const joinerExp = joinerData.experience || 0;
  const joinerMarksmanship = joinerData.marksmanship || 0;
  const joinerPhotoURL = joinerData.photoURL || '';

  party.positions[position] = {
    email: joinerEmail,
    displayName: joinerName,
    photoURL: joinerPhotoURL,
    rank: getRankTitle(joinerExp),
    marksmanship: joinerMarksmanship,
  };

  // Recalculate power (now using the fresh leaderCompletedCourses)
  party.overallPower = calculatePartyOverallPower(party);

  // Update leader
  await leaderDocRef.update({ activeSpecialOperationParty: party });

  // Update joiner
  await db.collection('players').doc(joinerEmail).update({
    activeSpecialOperation: operation,
    activeSpecialOperationParty: party
  });

  // Broadcast fresh party to EVERY member
  const updatedPartyPayload = { party };

  Object.values(party.positions || {}).forEach((member) => {
    if (!member?.displayName) return;
    const memberSocket = onlineSockets.get(member.displayName);
    if (memberSocket) {
      memberSocket.emit('special-op-party-update', updatedPartyPayload);
    }
  });

  // Also fire the join-result event
  const joinerSocket = onlineSockets.get(joinerName);
  if (joinerSocket) {
    joinerSocket.emit('special-op-join-result', { 
      success: true, 
      party: party 
    });
  }

  console.log(`[SPECIAL-OP] ${joinerName} joined ${operation} as ${position}`);
}

// ==================== LIVE MARKSMANSHIP SYNC FOR PARTY (NEW) ====================
async function syncPartyMemberMarksmanship(db, playerEmail, newMarksmanship, { onlineSockets }) {
  try {
    const playerDoc = await db.collection('players').doc(playerEmail).get();
    const p = playerDoc.data();
    if (!p?.activeSpecialOperationParty) return;

    const party = p.activeSpecialOperationParty;

    let changed = false;

    // Update this player's marksmanship in the party object
    for (const [position, occupant] of Object.entries(party.positions || {})) {
      if (occupant && occupant.email === playerEmail) {
        if (occupant.marksmanship !== newMarksmanship) {
          occupant.marksmanship = newMarksmanship;
          changed = true;
        }
        break;
      }
    }

    if (!changed) return;

    // Recalculate the entire party power (using latest marksmanship)
    party.overallPower = calculatePartyOverallPower(party);

    // Save the fresh party object to EVERY member
    const emailsInParty = Object.values(party.positions)
      .filter(o => o && o.email)
      .map(o => o.email);

    const batch = db.batch();
    for (const email of emailsInParty) {
      const docRef = db.collection('players').doc(email);
      batch.update(docRef, { activeSpecialOperationParty: party });
    }
    await batch.commit();

    // Broadcast live update to all online party members
    for (const email of emailsInParty) {
      const memberDoc = await db.collection('players').doc(email).get();
      const memberName = memberDoc.data()?.displayName;
      if (memberName) {
        const socket = onlineSockets.get(memberName);
        if (socket) {
          socket.emit('special-op-party-update', { party });
        }
      }
    }

    console.log(`[SPECIAL-OP] Live marksmanship sync for ${playerEmail} → party power now ${party.overallPower}`);
  } catch (e) {
    console.error('[SPECIAL-OP] Marksmanship sync error:', e);
  }
}

// ==================== LIVE TEAM SYNERGY BONUS SYNC ====================
async function syncPartyTeamSynergy(db, leaderEmail, { onlineSockets }) {
  try {
    const leaderDoc = await db.collection('players').doc(leaderEmail).get();
    const leaderData = leaderDoc.data();
    if (!leaderData?.activeSpecialOperationParty) {
      console.log(`[SPECIAL-OP] No active party for ${leaderEmail} — nothing to sync`);
      return;
    }

    let party = leaderData.activeSpecialOperationParty;

    // === FORCE FRESH DATA ===
    party = {
      ...party,                                    // shallow copy of top level
      leaderCompletedCourses: leaderData.completedCourses || [],
    };

    // Recalculate power using the fresh courses
    const oldPower = party.overallPower;
    party.overallPower = calculatePartyOverallPower(party);

    if (oldPower === party.overallPower) {
      console.log(`[SPECIAL-OP] Team Synergy sync — no power change for ${leaderEmail}`);
      return;
    }

    console.log(`[SPECIAL-OP] ✅ Team Synergy applied! ${leaderEmail} → new power: ${party.overallPower}`);

    // === CRITICAL: Use a completely fresh object + batch.set with merge:false to force write ===
    const freshParty = JSON.parse(JSON.stringify(party));   // deep clone

    const emailsInParty = Object.values(party.positions || {})
      .filter(o => o && o.email)
      .map(o => o.email);

    const batch = db.batch();
    for (const email of emailsInParty) {
      const docRef = db.collection('players').doc(email);
      batch.set(docRef, { 
        activeSpecialOperationParty: freshParty 
      }, { merge: true });   // merge:true is safe here because we are overwriting the whole field
    }
    await batch.commit();

    // Broadcast live update
    for (const email of emailsInParty) {
      const memberDoc = await db.collection('players').doc(email).get();
      const memberName = memberDoc.data()?.displayName;
      if (memberName) {
        const socket = onlineSockets.get(memberName);
        if (socket) {
          socket.emit('special-op-party-update', { party: freshParty });
        }
      }
    }
  } catch (e) {
    console.error('[SPECIAL-OP] Team Synergy sync error:', e);
  }
}

// ==================== CANCEL SPECIAL OPERATION ====================
async function handleCancelSpecialOp(db, socket, deps = {}) {
  const { onlineSockets } = deps;

  const email = socket.data.email;
  if (!email) return;

  // Fetch the player who is trying to cancel
  const callerDocRef = db.collection('players').doc(email);
  const callerDoc = await callerDocRef.get();
  if (!callerDoc.exists) return;

  let callerData = callerDoc.data();

  const party = callerData.activeSpecialOperationParty;
  if (!party) return;   // not in any operation

  // ==================== NEW: ONLY LEADER CAN CANCEL ====================
  if (party.leaderEmail !== email) {
    socket.emit('error', { 
      message: '❌ Only the Operation Leader can cancel this special operation.' 
    });
    console.log(`[SPECIAL-OP] Non-leader ${callerData.displayName || email} tried to cancel — blocked`);
    return;
  }
  // ===================================================================

  const leaderName = callerData.displayName || 'The leader';
  const cancelText = `${leaderName} has cancelled the operation.`;

  console.log(`[SPECIAL-OP] ${leaderName} cancelled "${party.operation || 'operation'}"`);

  // Collect all member emails (including leader)
  const memberEmails = Object.values(party.positions || {})
    .filter(m => m && m.email)
    .map(m => m.email);

  // === BATCH CLEAR FOR EVERY MEMBER ===
  const batch = db.batch();
  for (const memberEmail of memberEmails) {
    const memberRef = db.collection('players').doc(memberEmail);
    batch.update(memberRef, {
      activeSpecialOperation: null,
      activeSpecialOperationParty: admin.firestore.FieldValue.delete()
    });
  }
  await batch.commit();

  party.overallPower = calculatePartyOverallPower(party);

  // Send the cancellation message to all online members
  if (onlineSockets) {
    Object.values(party.positions || {}).forEach((member) => {
      if (!member?.displayName) return;

      const memberSocket = onlineSockets.get(member.displayName);
      if (memberSocket) {
        memberSocket.emit('private-message', {
          from: leaderName,
          msg: cancelText,
          id: `cancel-${Date.now()}`,
          isSystemCancel: true
        });
      }
    });
  }

  // === LIVE UI UPDATE FOR ALL ONLINE MEMBERS ===
  if (onlineSockets) {
    Object.values(party.positions || {}).forEach((member) => {
      if (!member?.displayName) return;
      const memberSocket = onlineSockets.get(member.displayName);
      if (memberSocket) {
        memberSocket.emit('update-stats', {
          activeSpecialOperation: null,
          activeSpecialOperationParty: null
        });

        memberSocket.emit('special-op-party-update', { party: null });
      }
    });
  }

  console.log(`[SPECIAL-OP] Cleared special operation for all ${memberEmails.length} party members`);
}

// ==================== ASSIGN SPECIAL-OP WEAPON (UPDATED - STORES WEAPON IN PARTY) ====================
async function handleAssignSpecialWeapon(db, socket, data, { onlineSockets }) {
  const email = socket.data.email;
  if (!email || !data?.weapon || !data?.position) {
    socket.emit('error', { message: 'Invalid special weapon assignment.' });
    return;
  }

  const docRef = db.collection('players').doc(email);
  const doc = await docRef.get();
  if (!doc.exists) return;

  let p = doc.data();
  if (!p.activeSpecialOperationParty) {
    socket.emit('error', { message: 'You are not in a special operation.' });
    return;
  }

  const party = p.activeSpecialOperationParty;
  const position = data.position;

  // Check position actually exists and is occupied by someone (including self)
  if (!party.positions[position]) {
    socket.emit('error', { message: 'Invalid position.' });
    return;
  }

  // Find and remove weapon from inventory
  const weaponToAssign = data.weapon;
  const index = p.inventory.findIndex(i =>
    i.name === weaponToAssign.name &&
    i.type === 'weapon' &&
    i.power === weaponToAssign.power
  );

  if (index === -1) {
    socket.emit('error', { message: 'Weapon not found in inventory.' });
    return;
  }

  // === MOVE WEAPON TO PARTY ===
  const removedWeapon = p.inventory.splice(index, 1)[0];

  // ==================== NEW: RETURN OLD WEAPON TO INVENTORY ====================
  const existingWeapon = party.positions[position].weapon;
  if (existingWeapon) {
    const { suppliedBy, ...returnedWeapon } = existingWeapon;
    p.inventory.push(returnedWeapon);
    console.log(`[SPECIAL-OP] Returned old weapon "${existingWeapon.name}" to ${p.displayName}'s inventory`);
  }
  // =====================================================================

  // Store full weapon object inside the position, remembering who supplied it
  // so it can be handed back after the operation is executed.
  party.positions[position].weapon = { ...removedWeapon, suppliedBy: email };

  party.overallPower = calculatePartyOverallPower(party);

  // === SAVE LEADER'S INVENTORY FIRST ===
  await docRef.set(p);

  // === CRITICAL: DEEP CLONE BEFORE BROADCAST ===
  const freshParty = JSON.parse(JSON.stringify(party));

  // Save to all members
  const memberEmails = Object.values(party.positions)
    .filter(m => m && m.email)
    .map(m => m.email);

  const batch = db.batch();
  for (const memberEmail of memberEmails) {
    const memberRef = db.collection('players').doc(memberEmail);
    batch.update(memberRef, { activeSpecialOperationParty: freshParty });
  }
  await batch.commit();

  // Emit fresh copy to everyone
  Object.values(party.positions).forEach((member) => {
    if (!member?.displayName) return;
    const memberSocket = onlineSockets.get(member.displayName);
    if (memberSocket) {
      memberSocket.emit('special-op-party-update', { party: freshParty });
    }
  });

  socket.emit('update-stats', prepareForClient(p));

  console.log(`[SPECIAL-OP] ${p.displayName} assigned ${removedWeapon.name} to ${position}`);
}

// ==================== LIVE RANK SYNC FOR SPECIAL OPS PARTY ====================
async function syncPartyMemberRank(db, playerEmail, newRank, { onlineSockets }) {
  // ← Added { onlineSockets } as 4th parameter
  try {
    const playerDoc = await db.collection('players').doc(playerEmail).get();
    const p = playerDoc.data();
    if (!p?.activeSpecialOperationParty) return;

    const party = p.activeSpecialOperationParty;
    const leaderEmail = party.leaderEmail;

    let changed = false;

    // Update this player's rank in the party object
    for (const [position, occupant] of Object.entries(party.positions)) {
      if (occupant && occupant.email === playerEmail) {
        if (occupant.rank !== newRank) {
          occupant.rank = newRank;
          changed = true;
        }
        break;
      }
    }

    if (!changed) return;

    // Save the updated party to EVERY member of the party
    const batch = db.batch();
    const emailsInParty = Object.values(party.positions)
      .filter(o => o && o.email)
      .map(o => o.email);

    for (const email of emailsInParty) {
      const docRef = db.collection('players').doc(email);
      batch.update(docRef, { activeSpecialOperationParty: party });
    }

    await batch.commit();

    // Notify all online party members
    for (const email of emailsInParty) {
      const memberDoc = await db.collection('players').doc(email).get();
      const memberName = memberDoc.data()?.displayName;
      if (memberName) {
        const socket = onlineSockets.get(memberName);
        if (socket) {
          socket.emit('special-op-party-update', { party });
        }
      }
    }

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

  const playerDocRef = db.collection('players').doc(email);
  const playerDoc = await playerDocRef.get();
  if (!playerDoc.exists) return;

  let playerData = playerDoc.data();
  const party = playerData.activeSpecialOperationParty;

  if (!party) {
    socket.emit('error', { message: 'You are not in any special operation.' });
    return;
  }

  // Safety: leaders must use Cancel instead
  if (party.leaderEmail === email) {
    socket.emit('error', { message: '❌ Leaders must use "Cancel Operation".' });
    return;
  }

  // Find which position this player occupies
  let positionToRemove = null;
  for (const [pos, occupant] of Object.entries(party.positions || {})) {
    if (occupant && occupant.email === email) {
      positionToRemove = pos;
      break;
    }
  }
  if (!positionToRemove) return;

  // Remove player from party
  party.positions[positionToRemove] = null;

  // Clear the leaver completely
  await playerDocRef.update({
    activeSpecialOperation: admin.firestore.FieldValue.delete(),
    activeSpecialOperationParty: admin.firestore.FieldValue.delete()
  });

  party.overallPower = calculatePartyOverallPower(party);

  // Update remaining members with the new (smaller) party
  const remainingEmails = Object.values(party.positions)
    .filter(m => m && m.email)
    .map(m => m.email);

  if (remainingEmails.length > 0) {
    const batch = db.batch();
    for (const remEmail of remainingEmails) {
      const ref = db.collection('players').doc(remEmail);
      batch.update(ref, { activeSpecialOperationParty: party });
    }
    await batch.commit();
  }

  // Broadcast updated party to everyone still in the party
  if (onlineSockets) {
    Object.values(party.positions).forEach((member) => {
      if (!member?.displayName) return;
      const memberSocket = onlineSockets.get(member.displayName);
      if (memberSocket) {
        memberSocket.emit('special-op-party-update', { party });
      }
    });
  }

  // Clear UI for the player who just left
  socket.emit('special-op-party-update', { party: null });
  socket.emit('update-stats', {
    activeSpecialOperation: null,
    activeSpecialOperationParty: null
  });

  console.log(`[SPECIAL-OP] ${displayName} left the operation (removed from ${positionToRemove})`);
}

// ==================== SPECIAL OP SUCCESS CHANCES ====================
// Step tables: a crew whose power is below minPower[i] gets chances[i];
// a crew at or above the last minPower gets the final (top-tier) chance.
const SPECIAL_OP_SUCCESS_TIERS = {
  "Raid cartel supply line": {
    minPower: [600, 900, 1200, 1500, 1800, 2100],
    chances:  [20,  30,  45,   60,   75,   90,   96]
  },
  "Bank Heist": {
    minPower: [1000, 1400, 1800, 2200, 2600, 3000, 3400],
    chances:  [20,   27,   40,   53,   65,   77,   87,   91]
  },
  "Siege military base": {
    minPower: [1600, 2100, 2600, 3100, 3600, 4100, 4600],
    chances:  [18,   23,   33,   45,   57,   69,   79,   81]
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

// ==================== EXECUTE SPECIAL OPERATION ====================
// TESTING VERSION: rolls success from crew power and shows the result.
// No loot, money or damage is applied yet. Assigned weapons go back to
// whoever supplied them, and the party is cleared for every member.
async function handleExecuteSpecialOp(db, socket, { onlineSockets }) {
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
      const overallPower = calculatePartyOverallPower(party);
      const successChance = getSpecialOpSuccessChance(party.operation, overallPower);
      const success = Math.random() * 100 < successChance;

      // Group assigned weapons by who supplied them (older parties fall back to the leader).
      const returnsBySupplier = new Map();
      for (const occupant of Object.values(party.positions)) {
        if (!occupant?.weapon) continue;
        const { suppliedBy, ...weapon } = occupant.weapon;
        const supplier = suppliedBy || email;
        if (!returnsBySupplier.has(supplier)) returnsBySupplier.set(supplier, []);
        returnsBySupplier.get(supplier).push(weapon);
      }

      const memberEmails = [...new Set(
        Object.values(party.positions).filter(m => m?.email).map(m => m.email)
      )];

      // Read every supplier other than the leader before any writes.
      const supplierDocs = new Map();
      for (const supplier of returnsBySupplier.keys()) {
        if (supplier === email) continue;
        const ref = db.collection('players').doc(supplier);
        supplierDocs.set(supplier, { ref, doc: await transaction.get(ref) });
      }

      // ---------- Writes ----------
      const leaderInventory = Array.isArray(leaderData.inventory) ? leaderData.inventory : [];
      leaderData.inventory = leaderInventory.concat(returnsBySupplier.get(email) || []);
      leaderData.activeSpecialOperation = null;
      delete leaderData.activeSpecialOperationParty;
      transaction.set(leaderRef, leaderData);

      for (const [supplier, { ref, doc }] of supplierDocs) {
        if (!doc.exists) continue;
        const inv = Array.isArray(doc.data().inventory) ? doc.data().inventory : [];
        transaction.update(ref, { inventory: inv.concat(returnsBySupplier.get(supplier)) });
      }

      for (const memberEmail of memberEmails) {
        if (memberEmail === email) continue;
        transaction.update(db.collection('players').doc(memberEmail), {
          activeSpecialOperation: null,
          activeSpecialOperationParty: admin.firestore.FieldValue.delete()
        });
      }

      return { party, overallPower, successChance, success, leaderData, suppliers: [...supplierDocs.keys()] };
    });
  } catch (err) {
    const messages = {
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

  const { party, overallPower, successChance, success, leaderData, suppliers } = result;

  const payload = {
    success,
    operation: party.operation,
    overallPower,
    successChance,
    message: success
      ? `${party.operation} was a success!`
      : `${party.operation} failed. Your crew was forced to retreat.`
  };

  // Notify every online crew member and clear their party UI.
  for (const member of Object.values(party.positions)) {
    if (!member?.displayName) continue;
    const memberSocket = onlineSockets.get(member.displayName);
    if (!memberSocket) continue;

    memberSocket.emit('special-op-party-update', { party: null });
    memberSocket.emit('update-stats', member.email === party.leaderEmail
      ? prepareForClient(leaderData)
      : { activeSpecialOperation: null, activeSpecialOperationParty: null });
    memberSocket.emit('special-op-result', payload);
  }

  // Non-leader suppliers got weapons back: refresh their inventory too.
  for (const supplier of suppliers) {
    const supplierDoc = await db.collection('players').doc(supplier).get();
    const supplierSocket = supplierDoc.exists && onlineSockets.get(supplierDoc.data().displayName);
    if (supplierSocket) supplierSocket.emit('update-stats', prepareForClient(supplierDoc.data()));
  }

  console.log(`[SPECIAL-OP] ${leaderData.displayName || email} executed "${party.operation}" — power ${overallPower}, chance ${successChance}%, ${success ? 'SUCCESS' : 'FAILED'}`);
}

module.exports = {
  specialOperationConfigs,
  getSpecialOpSuccessChance,
  handleExecuteSpecialOp,
  handleInitiateSpecialOp,
  handleCancelSpecialOp,
  handleAssignSpecialWeapon,
  handleAcceptSpecialOpInvite,
  syncPartyMemberRank,
  handleLeaveSpecialOp,
  syncPartyMemberMarksmanship,
  syncPartyTeamSynergy
};