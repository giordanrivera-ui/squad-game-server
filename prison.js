const { prepareForClient, addExperienceAndGrantPoints, changedFields } = require('./utils');
const { getSentenceForRank } = require('./operations_prison_chance');

const FAILED_RESCUE_MS = 60000; // 10 seconds less for lower ranks (see getSentenceForRank)

// ==================== PRISONER LIST (in memory) ====================
// Key: displayName, Value: prisonEndTime. Shared with operations.js and the
// login handler in server.js, which add players to it.
const imprisonedPlayers = new Map();

let deps = null; // { db, io }, set by startPrisonSystem

// Tell every player the current prison list.
function broadcastPrisonList(io) {
  const prisonList = Array.from(imprisonedPlayers, ([displayName, prisonEndTime]) => ({
    displayName,
    prisonEndTime
  }));
  io.emit('prison-list-update', {
    list: prisonList,
    serverTime: Date.now()
  });
}

// Take a player who died off the list. Does nothing if they are not on it.
function removeFromPrisonList(displayName, io) {
  if (imprisonedPlayers.delete(displayName) && io) broadcastPrisonList(io);
}

// ==================== RELEASE A PLAYER FROM PRISON ====================
async function releasePlayerFromPrison(displayName) {
  if (!displayName || !deps) return;
  const { db, io } = deps;

  try {
    // 1. Remove from memory Map
    imprisonedPlayers.delete(displayName);

    // 2. Find the player in Firestore and clear their prison time
    const query = await db.collection('players')
      .where('displayName', '==', displayName)
      .limit(1)
      .get();

    if (!query.empty) {
      await query.docs[0].ref.update({
        prisonEndTime: 0
      });
    }

    console.log(`[PRISON] ${displayName} has been released from prison`);

    // 3. Tell all players the prison list has changed
    broadcastPrisonList(io);

  } catch (err) {
    console.error(`[PRISON] Failed to release ${displayName}:`, err);
  }
}

// ==================== LOAD PRISONERS FROM DATABASE ON STARTUP ====================
async function loadActiveImprisonedPlayers(db) {
  const now = Date.now();
  console.log('[PRISON] Loading prisoners from database on startup...');

  try {
    // Get ALL players who have ANY prisonEndTime set (even if it's in the past)
    const snapshot = await db.collection('players')
      .where('prisonEndTime', '>', 0)
      .get();

    let loaded = 0;
    let cleaned = 0;

    for (const doc of snapshot.docs) {
      const data = doc.data();
      const displayName = data.displayName;
      const prisonEndTime = data.prisonEndTime;

      if (!displayName) continue;

      if (prisonEndTime > now) {
        // Still in prison → load into memory
        imprisonedPlayers.set(displayName, prisonEndTime);
        loaded++;
      } else {
        // Prison time has already passed → clean it up in the database
        await doc.ref.update({ prisonEndTime: 0 });
        cleaned++;
      }
    }

    console.log(`[PRISON] Startup complete. Loaded ${loaded} active prisoners. Cleaned up ${cleaned} expired prison records.`);

  } catch (err) {
    console.error('[PRISON] Error during startup recovery:', err);
  }
}

// ==================== START ====================
// Call once when the server starts: loads prisoners from the database, then
// checks every second for sentences that have ended. Releasing also clears
// prisonEndTime in Firestore, so players are free even if they reconnect later.
async function startPrisonSystem(db, io) {
  deps = { db, io };

  setInterval(async () => {
    const now = Date.now();
    const toRelease = [];

    for (const [displayName, prisonEndTime] of imprisonedPlayers.entries()) {
      if (prisonEndTime <= now) {
        toRelease.push(displayName);
      }
    }

    for (const name of toRelease) {
      await releasePlayerFromPrison(name);
    }
  }, 1000);

  await loadActiveImprisonedPlayers(db);
}

// ==================== SOCKET HANDLERS ====================
function handleRequestPrisonList(io) {
  broadcastPrisonList(io);
}

async function handleAttemptRescue(db, socket, targetDisplayName, {
  io,
  onlineSockets
}) {
  const saverName = socket.data.displayName;
  const saverEmail = socket.data.email;
  if (!saverName || !saverEmail || saverName === targetDisplayName) return;

  const saverDocRef = db.collection('players').doc(saverEmail);
  // Both are looked up before any check: a wait between the checks and the rescue
  // would let two players rescue the same prisoner at once.
  const [saverDoc, targetQuery] = await Promise.all([
    saverDocRef.get(),
    db.collection('players').where('displayName', '==', targetDisplayName).limit(1).get()
  ]);
  if (!saverDoc.exists) return;

  let saver = saverDoc.data();
  const saverStealth = saver.stealth || 0;

  if (saver.dead) {
    socket.emit('rescue-result', { success: false, message: 'You are dead and cannot rescue anyone.' });
    return;
  }

  if (Date.now() < (saver.prisonEndTime || 0)) {
    socket.emit('rescue-result', { success: false, message: 'You are in prison and cannot rescue others.' });
    return;
  }

  if (!imprisonedPlayers.has(targetDisplayName)) {
    socket.emit('rescue-result', { success: false, message: 'That player is not in prison.' });
    return;
  }

  // A dead player has no name in the database any more, so they are not found
  if (targetQuery.empty || targetQuery.docs[0].data().dead) {
    removeFromPrisonList(targetDisplayName, io);
    socket.emit('rescue-result', { success: false, message: 'That player is not in prison.' });
    return;
  }

  // 75% rescue chance, 80% with 20 or more stealth.
  let rescueChance = 0.75;
  if (saverStealth >= 20) {
    rescueChance = 0.80;
  }

  const isSuccess = Math.random() < rescueChance;

  if (isSuccess) {
    await releasePlayerFromPrison(targetDisplayName);

    await targetQuery.docs[0].ref.update({ lastLowLevelOp: 0 });

    // Also updates the rank and gives the attribute points if this is a rank-up.
    // No reward (null) if they were killed since the check above.
    saver = await db.runTransaction(async (t) => {
      const doc = await t.get(saverDocRef);
      if (!doc.exists || doc.data().dead) return null;
      const p = await addExperienceAndGrantPoints(saverDocRef, doc.data(), 15);
      t.update(saverDocRef, changedFields(doc.data(), p));
      return p;
    });

    if (saver) {
      socket.emit('rescue-result', {
        success: true,
        message: `You successfully rescued ${targetDisplayName}! +15 EXP`
      });
      socket.emit('update-stats', prepareForClient(saver));
    }

    const rescuedSocket = onlineSockets.get(targetDisplayName);
    if (rescuedSocket) {
      rescuedSocket.emit('update-stats', { prisonEndTime: 0 });
      rescuedSocket.emit('player-rescued', {
        rescuer: saverName,
        message: `You were rescued by ${saverName}!`
      });
      rescuedSocket.emit('rescue-result', {
        success: true,
        message: 'You have been rescued from prison!'
      });
    }
  } else {
    const sentenceMs = getSentenceForRank(FAILED_RESCUE_MS, saver.experience);
    const prisonEnd = Date.now() + sentenceMs;
    saver.prisonEndTime = prisonEnd;
    imprisonedPlayers.set(saverName, prisonEnd);

    await saverDocRef.update({ prisonEndTime: prisonEnd });

    broadcastPrisonList(io);

    socket.emit('update-stats', prepareForClient(saver));
    socket.emit('rescue-result', {
      success: false,
      message: `Rescue failed! You have been sent to prison for ${sentenceMs / 1000} seconds.`
    });
  }
}

module.exports = {
  imprisonedPlayers,
  startPrisonSystem,
  releasePlayerFromPrison,
  removeFromPrisonList,
  broadcastPrisonList,
  handleRequestPrisonList,
  handleAttemptRescue
};