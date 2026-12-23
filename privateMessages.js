// privateMessages.js
/**
 * Private messaging (DMs) socket handler.
 * Handles sending private messages between players, including structured messages
 * (e.g. special_invite), real-time delivery, and FCM push notifications.
 */

const { getSpecialOpCooldownRemaining, formatCooldown, recordSpecialOpInvite } = require('./specialOperations.js');
const { recordSquadInvite } = require('./squads.js');

// The app may not write to Firestore (see the Firestore rules), so everything a
// player does with their messages is saved here.
const MAX_PUSH_TOKENS = 5; // phones per player that get notifications

const isShortText = (value, max = 200) => typeof value === 'string' && value.length > 0 && value.length <= max;

// The other player in a saved private message.
const partnerOf = (m) => (m?.data?.isFromMe ? m.data.to : m?.data?.from);

// Changes the player's saved messages in one step. `change` gets the list and
// returns the new one, or the same list if nothing needs saving.
async function updateMessages(db, email, change) {
  const playerRef = db.collection('players').doc(email);
  await db.runTransaction(async (transaction) => {
    const doc = await transaction.get(playerRef);
    const messages = doc.exists ? doc.data().messages : null;
    if (!Array.isArray(messages)) return;
    const updated = change(messages);
    if (updated !== messages) transaction.update(playerRef, { messages: updated });
  });
}

// Changes only the messages that match; everything else stays as it is.
function mapMatching(messages, matches, change) {
  return messages.some(matches) ? messages.map(m => (matches(m) ? change(m) : m)) : messages;
}

function removeMatching(messages, matches) {
  return messages.some(matches) ? messages.filter(m => !matches(m)) : messages;
}

// data: { id, announcement: true/false }
async function deleteMessage(db, admin, email, data) {
  const id = data?.id;
  if (!isShortText(id)) return;
  if (data.announcement === true) {
    // Announcements are shared by everyone, so only remember that this player deleted it.
    await db.collection('players').doc(email).update({
      deletedAnnouncementIds: admin.firestore.FieldValue.arrayUnion(id)
    });
    await updateMessages(db, email, list => removeMatching(list, m => m?.type === 'announcement' && m.id === id));
  } else {
    await updateMessages(db, email, list => removeMatching(list, m => m?.type === 'private' && String(m.data?.id) === id));
  }
}

async function deleteConversation(db, email, data) {
  const partner = data?.partner;
  if (!isShortText(partner)) return;
  await updateMessages(db, email, list => removeMatching(list, m => m?.type === 'private' && partnerOf(m) === partner));
}

// Keeps showing "accepted" / "declined" on an invite. This is only what the card
// shows: joining is always checked against the server's own invite record.
async function saveInviteResponse(db, email, data) {
  const { id, response } = data || {};
  if (!isShortText(id) || !['accepted', 'declined'].includes(response)) return;
  await updateMessages(db, email, list => mapMatching(
    list,
    m => m?.type === 'private' && !m.data?.isFromMe && String(m.data?.id) === id
      && ['special_invite', 'squad_invite'].includes(m.data?.msg?.type),
    m => ({ ...m, data: { ...m.data, msg: { ...m.data.msg, response } } })
  ));
}

// Saves the address Firebase uses to send notifications to this phone.
async function savePushToken(db, admin, email, token) {
  if (!isShortText(token, 4096)) return;

  // One phone belongs to whoever logged in last, so another account on it
  // stops getting its notifications there.
  const others = await db.collection('players').where('fcmTokens', 'array-contains', token).get();
  await Promise.all(others.docs.filter(d => d.id !== email).map(d => d.ref.update({
    fcmTokens: admin.firestore.FieldValue.arrayRemove(token)
  })));

  const playerRef = db.collection('players').doc(email);
  await db.runTransaction(async (transaction) => {
    const doc = await transaction.get(playerRef);
    if (!doc.exists) return;
    const tokens = Array.isArray(doc.data().fcmTokens) ? doc.data().fcmTokens : [];
    if (tokens[tokens.length - 1] === token) return;
    transaction.update(playerRef, {
      fcmTokens: [...tokens.filter(t => t !== token), token].slice(-MAX_PUSH_TOKENS)
    });
  });
}

// Remembers on the server what the player has read, so the red dot does not
// come back in the next session.
// data: { partner } = that chat was opened, { announcementIds } = those were seen.
async function saveMessagesRead(db, admin, email, data) {
  const partner = data?.partner;
  const ids = Array.isArray(data?.announcementIds)
    ? data.announcementIds.filter(id => typeof id === 'string' && id.length <= 200).slice(0, 500)
    : [];

  if (ids.length > 0) {
    await db.collection('players').doc(email).update({ readAnnouncementIds: admin.firestore.FieldValue.arrayUnion(...ids) });
  }

  if (isShortText(partner)) {
    await updateMessages(db, email, list => mapMatching(
      list,
      m => m?.type === 'private' && m.isRead === false && partnerOf(m) === partner,
      m => ({ ...m, isRead: true })
    ));
  }
}

module.exports = function registerPrivateMessaging(io, socket, deps) {
  const { db, admin, onlineSockets } = deps;

  const onSave = (event, save) => socket.on(event, async (data) => {
    const email = socket.data.email;
    if (!email) return;
    try {
      await save(email, data);
    } catch (err) {
      console.error(`[MESSAGES] ${event} failed:`, err);
    }
  });

  onSave('messages-read', (email, data) => saveMessagesRead(db, admin, email, data));
  onSave('delete-message', (email, data) => deleteMessage(db, admin, email, data));
  onSave('delete-conversation', (email, data) => deleteConversation(db, email, data));
  onSave('invite-response', (email, data) => saveInviteResponse(db, email, data));
  onSave('push-token', (email, data) => savePushToken(db, admin, email, data?.token));

  socket.on('private-message', async (data) => {
    if (!data || typeof data.to !== 'string') return;

    const from = socket.data.displayName;
    const msgId = data.id || Date.now().toString();

    // Support both plain text and structured messages (e.g. special_invite)
    let messageContent;
    if (typeof data.msg === 'string') {
      messageContent = data.msg;
    } else if (data.type === 'special_invite' || data.type) {
      messageContent = { ...data };
    } else {
      return;
    }

    const baseMsg = {
      from,
      msg: messageContent,
      id: msgId
    };

    try {
      // Find recipient by displayName
      const querySnapshot = await db.collection('players')
        .where('displayName', '==', data.to)
        .limit(1)
        .get();

      if (querySnapshot.empty) {
        if (data.type === 'squad_invite') {
          socket.emit('squad-invite-result', { success: false, target: data.to, message: `Player ${data.to} was not found.` });
        }
        if (data.type === 'special_invite') {
          socket.emit('special-invite-result', { success: false, target: data.to, message: `Player ${data.to} was not found.` });
        }
        return;
      }

      const recipientDoc = querySnapshot.docs[0];
      const recipientData = recipientDoc.data();
      const toEmail = recipientDoc.id;

      // Special op invites: refuse if the invited player is on special op cooldown.
      if (data.type === 'special_invite') {
        const cooldownLeft = getSpecialOpCooldownRemaining(recipientData);
        if (cooldownLeft > 0) {
          socket.emit('special-invite-result', {
            success: false,
            target: data.to,
            message: `${data.to} can't join a special operation for another ${formatCooldown(cooldownLeft)}.`
          });
          return;
        }

        // The server checks the invite (sender leads an op, real empty position,
        // invitee not already in an op) and records it; joining needs this record.
        const leaderDoc = await db.collection('players').doc(socket.data.email).get();
        const check = await recordSpecialOpInvite(db, {
          leaderEmail: socket.data.email,
          leaderData: leaderDoc.exists ? leaderDoc.data() : null,
          inviteeEmail: toEmail,
          inviteeData: recipientData,
          position: data.position,
        });
        if (!check.ok) {
          socket.emit('special-invite-result', { success: false, target: data.to, message: check.message });
          return;
        }

        // The invite card shows what the server checked, not what the app sent
        // (and never the leader's email address).
        messageContent = {
          type: 'special_invite',
          leader: from,
          position: data.position,
          operation: check.operation,
          target: data.to,
        };
        baseMsg.msg = messageContent;
      }

      // Squad invites: the server checks the sender can invite and records the
      // invite; joining needs this record. The card shows the server's values.
      if (data.type === 'squad_invite') {
        const inviterDoc = await db.collection('players').doc(socket.data.email).get();
        const check = await recordSquadInvite(db, {
          inviterEmail: socket.data.email,
          inviterData: inviterDoc.exists ? inviterDoc.data() : null,
          inviteeEmail: toEmail,
          inviteeData: recipientData,
        });
        if (!check.ok) {
          socket.emit('squad-invite-result', { success: false, target: data.to, message: check.message });
          return;
        }
        messageContent = {
          type: 'squad_invite',
          from,
          squadId: check.squadId,
          squadName: check.squadName,
          target: data.to,
        };
        baseMsg.msg = messageContent;
      }

      // Save to recipient's messages (unread)
      const msgForRecipient = {
        type: 'private',
        data: baseMsg,
        timestamp: new Date().toISOString(),
        isRead: false
      };

      await recipientDoc.ref.update({
        messages: admin.firestore.FieldValue.arrayUnion(msgForRecipient)
      });

      // Save to sender's messages (marked as read + isFromMe)
      const senderDoc = await db.collection('players').doc(socket.data.email).get();
      if (senderDoc.exists) {
        const msgForSender = {
          type: 'private',
          data: {
            ...baseMsg,
            to: data.to,
            isFromMe: true
          },
          timestamp: new Date().toISOString(),
          isRead: true
        };

        await senderDoc.ref.update({
          messages: admin.firestore.FieldValue.arrayUnion(msgForSender)
        });
      }

      // Real-time delivery if recipient is online
      const targetSocket = onlineSockets.get(data.to);
      if (targetSocket) {
        targetSocket.emit('private-message', baseMsg);
      }
      // Offline → FCM push notification
      else if (recipientData.fcmTokens?.length > 0) {
        const fcmMessage = {
          notification: {
            title: `${from} sent a message`,
            body: typeof data.msg === 'string' ? data.msg : 'New message'
          },
          android: { priority: 'high' },
          data: {
            type: 'private',
            sender: from,
            msg: typeof data.msg === 'string' ? data.msg : JSON.stringify(messageContent),
            id: String(msgId)
          },
          tokens: recipientData.fcmTokens
        };

        // The message is already saved: a failed notification must not fail the send.
        admin.messaging().sendEachForMulticast(fcmMessage).catch((err) => {
          console.error('[MESSAGES] Notification failed:', err.message || err);
        });
      }

      // Echo back to sender
      socket.emit('private-message', {
        ...baseMsg,
        to: data.to,
        isFromMe: true
      });

      if (data.type === 'special_invite') {
        socket.emit('special-invite-result', { success: true, target: data.to });
      }
      if (data.type === 'squad_invite') {
        socket.emit('squad-invite-result', { success: true, target: data.to });
      }

    } catch (err) {
      console.error('private-message error:', err);
      if (data.type === 'special_invite') {
        socket.emit('special-invite-result', { success: false, target: data.to, message: 'Could not send the invitation. Please try again.' });
      }
      if (data.type === 'squad_invite') {
        socket.emit('squad-invite-result', { success: false, target: data.to, message: 'Could not send the invitation. Please try again.' });
      }
      // Optional: emit an error back to the sender
      // socket.emit('error', { type: 'private-message', message: 'Failed to send message' });
    }
  });
};