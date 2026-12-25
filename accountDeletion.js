// accountDeletion.js
/**
 * Permanently deleting an account. Required by Google Play, both in the app
 * ('delete-account' on the socket) and on a web page (/delete-account, see
 * accountDeletionPage.js) for people who no longer have the app.
 *
 * Deleted: the login, the player record (with messages and push tokens), the
 * transaction history, DNA, taxi business, invites, ad records, placed bounties,
 * profiles of dead characters and the profile photo. Hospitals, blackjack tables
 * and squad and special op places are given up first.
 * Kept: character names (without the email), so nobody can take them over,
 * messages in other players' inboxes, and reports (without the email). The web page
 * tells people this. If you store something new about a player, add it to wipeData below.
 *
 * The login goes last, so someone whose deletion failed halfway can try again.
 */

const admin = require('firebase-admin');
const { markPlayerAsDead } = require('./combat.js');
const { handleCancelSpecialOp, handleLeaveSpecialOp } = require('./specialOperations.js');
const { leaveSquad } = require('./squads.js');
const { gameRef, continueGame } = require('./blackjackGame');
const { ownershipService } = require('./hospital/services/OwnershipService');
const { redisClient } = require('./redis');
const { taxiService } = require('./taxi/application/TaxiService');
const { imprisonedPlayers, broadcastPrisonList } = require('./prison');
const { cancelHitExpiry, scheduleHitExpiry } = require('./hitlistExpiry');
const { unregisterPlayerBonds } = require('./bonds.js');
const { forgetPlayer } = require('./chatSafety.js');
const { forgetAcceptedTerms } = require('./termsOfUse.js');

const RECENT_LOGIN_MS = 5 * 60 * 1000; // the password must have been entered this recently
const FINAL_SWEEP_MS = 10 * 1000;
const PHOTO_BUCKET = process.env.FIREBASE_STORAGE_BUCKET || 'squad-game-1d87d.firebasestorage.app';

class AccountError extends Error {}

const deleting = new Set(); // emails being deleted right now; they can't log in
const isBeingDeleted = (email) => deleting.has(email);

// Login tokens stay valid for up to an hour after the account is gone, so check this
// before creating a new player record.
async function accountExists(uid) {
  try {
    await admin.auth().getUser(uid);
    return true;
  } catch (err) {
    if (err.code === 'auth/user-not-found') return false;
    throw err;
  }
}

// Whose account it is, from a login token that was made with the password just now.
async function verifyRecentLogin(idToken) {
  if (typeof idToken !== 'string' || !idToken) throw new AccountError('Please log in again.');
  let decoded;
  try {
    decoded = await admin.auth().verifyIdToken(idToken, true); // true: refuses deleted accounts
  } catch (err) {
    console.error('[ACCOUNT] Login token refused:', err.message);
    throw new AccountError('Please log in again.');
  }
  if (Date.now() - (decoded.auth_time || 0) * 1000 > RECENT_LOGIN_MS) {
    throw new AccountError('Please enter your password again.');
  }
  return decoded;
}

// ==================== STEPS ====================
// Stops every connection of this player from changing anything, and ends all of
// them except `keep` (the one that asked, which still gets the result).
function lockOutConnections({ io, removeFromOnlineList }, email, keep) {
  for (const s of [...io.sockets.sockets.values()]) {
    if (s.data?.email !== email) continue;
    const name = s.data.displayName;
    s.data.email = null;
    s.data.displayName = null;
    if (name) removeFromOnlineList(name);
    if (s === keep) continue;
    s.emit('auth-error', { message: 'This account was deleted.' });
    s.disconnect(true);
  }
}

// Leaves everything that is shared with other players.
async function leaveSharedThings({ db, io, onlineSockets, lootDecisionWindows, crimeWitnessOpportunities }, email) {
  const playerRef = db.collection('players').doc(email);
  const player = (await playerRef.get()).data();
  if (!player) return;
  const name = player.displayName;

  // Gives weapons in the crew back to their owners
  const party = player.activeSpecialOperationParty;
  if (party) {
    const nobody = { data: { email, displayName: name }, emit() {} };
    const leave = party.leaderEmail === email ? handleCancelSpecialOp : handleLeaveSpecialOp;
    await leave(db, nobody, { onlineSockets });
  }
  if (player.squadId) {
    await leaveSquad(db, email);
    io.emit('squads-changed');
  }

  await playerRef.update({ dead: true });

  // A running blackjack game is lost, so the table's money isn't held forever
  const game = gameRef(db, email);
  if ((await game.get()).exists) {
    await game.update({ expiresAt: 0 });
    const played = await continueGame(db, email, null);
    if (played) io.emit('blackjack-table-changed', { location: played.game.location });
  }

  // Everything that also happens when a character dies: blackjack tables, taxis,
  // bonds, property tax and frozen loot
  if (name && !player.dead) await markPlayerAsDead(db, player, email, name, io, lootDecisionWindows);
  if (name) {
    crimeWitnessOpportunities.delete(name);
    if (imprisonedPlayers.delete(name)) broadcastPrisonList(io);

    // Bounties on them end now, so the posters get their money back
    const onThem = await db.collection('hitlist').where('target', '==', name).where('active', '==', true).get();
    for (const doc of onThem.docs) {
      if (doc.data().posterEmail !== email) scheduleHitExpiry(doc.id, Date.now());
    }
  }

  // Usually done above already, except for a character who was dead before
  await ownershipService.releaseAllOf(email);
}

async function deleteWhere(db, collection, field, email) {
  const found = await db.collection(collection).where(field, '==', email).get();
  await Promise.all(found.docs.map(doc => doc.ref.delete()));
  return found.docs;
}

async function wipeData(db, email) {
  unregisterPlayerBonds(email);
  await taxiService.resetPlayer(email);
  await redisClient.del(`hospital:income:buffer:${email}`)
    .catch(err => console.error('[ACCOUNT] Could not clear the hospital income in Redis:', err.message));

  for (const hit of await deleteWhere(db, 'hitlist', 'posterEmail', email)) cancelHitExpiry(hit.id);
  await deleteWhere(db, 'squadInvites', 'inviteeEmail', email);
  await deleteWhere(db, 'squadInvites', 'inviterEmail', email);
  await deleteWhere(db, 'specialOpInvites', 'leaderEmail', email);
  await deleteWhere(db, 'specialOpInvites', 'inviteeEmail', email);
  await deleteWhere(db, 'adSessions', 'email', email);
  await deleteWhere(db, 'adRewards', 'email', email);

  // Dead characters: the profile goes, the name stays taken but without the email
  await deleteWhere(db, 'deadProfiles', 'originalEmail', email);
  const names = await db.collection('accountNames').where('email', '==', email).get();
  for (const doc of names.docs) {
    await db.collection('deadProfiles').doc(doc.id).delete();
    await doc.ref.delete();
  }
  const usedNames = await db.collection('usedNames').where('originalEmail', '==', email).get();
  await Promise.all(usedNames.docs.map(doc => doc.ref.update({ originalEmail: admin.firestore.FieldValue.delete() })));

  await forgetPlayer(db, email, admin.firestore.FieldValue.delete());
  await forgetAcceptedTerms(db, email);
  await db.collection('blackjackGames').doc(email).delete();
  await db.collection('characterDna').doc(email).delete();
  await db.recursiveDelete(db.collection('players').doc(email)); // with the transactions in it
}

// ==================== DELETE ====================
// deps: { db, io, onlineSockets, removeFromOnlineList, lootDecisionWindows, crimeWitnessOpportunities }
async function deleteAccount(deps, { uid, email, email_verified: verified }, keep = null) {
  if (!email) throw new AccountError('Please log in again.');
  if (deleting.has(email)) throw new AccountError('This account is already being deleted.');
  deleting.add(email);

  try {
    // Without a confirmed email they never got into the game, so there is only a login
    if (verified) {
      lockOutConnections(deps, email, keep);
      await leaveSharedThings(deps, email);
      await wipeData(deps.db, email);
      await admin.storage().bucket(PHOTO_BUCKET).deleteFiles({ prefix: `profile_pics/${uid}/` });
    }
    await admin.auth().deleteUser(uid);
  } catch (err) {
    deleting.delete(email);
    throw err;
  }
  console.log('[ACCOUNT] An account was deleted');

  // An action that was still being saved could have put something back
  setTimeout(async () => {
    try {
      if (verified) await wipeData(deps.db, email);
    } catch (err) {
      console.error('[ACCOUNT] The final sweep failed:', err);
    } finally {
      deleting.delete(email);
    }
  }, FINAL_SWEEP_MS);
}

const FAILED = 'Something went wrong. Please try again.';
const messageFor = (err) => {
  if (err instanceof AccountError) return err.message;
  console.error('[ACCOUNT] Deleting an account failed:', err);
  return FAILED;
};

// data: { idToken }, a login token made right after the player entered their password
async function handleDeleteAccount(deps, socket, data) {
  const email = socket.data.email;
  if (!email) return;
  try {
    const login = await verifyRecentLogin(data?.idToken);
    if (login.email !== email) throw new AccountError('Please log in again.');
    await deleteAccount(deps, login, socket);
    socket.emit('delete-account-result', { success: true });
    setTimeout(() => socket.disconnect(true), 3000); // the app normally leaves by itself
  } catch (err) {
    socket.emit('delete-account-result', { success: false, message: messageFor(err) });
    // Already locked out: they have to log in again before anything else works
    if (!socket.data.email) setTimeout(() => socket.disconnect(true), 3000);
  }
}

module.exports = {
  AccountError, isBeingDeleted, accountExists, verifyRecentLogin, deleteAccount, handleDeleteAccount, messageFor,
};
