const { prepareForClient } = require('./utils');

function handleRequestPrisonList(io, imprisonedPlayers) {
  const prisonList = Array.from(imprisonedPlayers, ([displayName, prisonEndTime]) => ({
    displayName,
    prisonEndTime
  }));
  io.emit('prison-list-update', {
    list: prisonList,
    serverTime: Date.now()
  });
}

async function handleAttemptRescue(db, socket, targetDisplayName, {
  io,
  imprisonedPlayers,
  onlineSockets,
  releasePlayerFromPrison
}) {
  const saverName = socket.data.displayName;
  const saverEmail = socket.data.email;
  if (!saverName || !saverEmail || saverName === targetDisplayName) return;

  const saverDocRef = db.collection('players').doc(saverEmail);
  const saverDoc = await saverDocRef.get();
  if (!saverDoc.exists) return;

  let saver = saverDoc.data();
  const saverStealth = saver.stealth || 0;

  if (Date.now() < (saver.prisonEndTime || 0)) {
    socket.emit('rescue-result', { success: false, message: 'You are in prison and cannot rescue others.' });
    return;
  }

  if (!imprisonedPlayers.has(targetDisplayName)) {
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

    const targetQuery = await db.collection('players')
      .where('displayName', '==', targetDisplayName)
      .limit(1)
      .get();

    if (!targetQuery.empty) {
      await targetQuery.docs[0].ref.update({ lastLowLevelOp: 0 });
    }

    saver.experience = (saver.experience || 0) + 15;
    await saverDocRef.set(saver);

    socket.emit('rescue-result', {
      success: true,
      message: `You successfully rescued ${targetDisplayName}! +15 EXP`
    });
    socket.emit('update-stats', prepareForClient(saver));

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
    const prisonEnd = Date.now() + 60000;
    saver.prisonEndTime = prisonEnd;
    imprisonedPlayers.set(saverName, prisonEnd);

    await saverDocRef.set(saver);

    const prisonList = Array.from(imprisonedPlayers, ([dn, et]) => ({
      displayName: dn,
      prisonEndTime: et
    }));
    io.emit('prison-list-update', {
      list: prisonList,
      serverTime: Date.now()
    });

    socket.emit('update-stats', prepareForClient(saver));
    socket.emit('rescue-result', {
      success: false,
      message: 'Rescue failed! You have been sent to prison for 60 seconds.'
    });
  }
}

module.exports = {
  handleRequestPrisonList,
  handleAttemptRescue
};