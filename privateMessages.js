// privateMessages.js
/**
 * Private messaging (DMs) socket handler.
 * Handles sending private messages between players, including structured messages
 * (e.g. special_invite), real-time delivery, and FCM push notifications.
 */

const { getSpecialOpCooldownRemaining, formatCooldown, recordSpecialOpInvite } = require('./specialOperations.js');
const { recordSquadInvite } = require('./squads.js');

module.exports = function registerPrivateMessaging(io, socket, deps) {
  const { db, admin, onlineSockets } = deps;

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
            id: msgId
          },
          tokens: recipientData.fcmTokens
        };

        await admin.messaging().sendEachForMulticast(fcmMessage);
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