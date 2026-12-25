// chatSafety.js
/**
 * Keeps chat safe: limits on messages, blocking and reporting players. Google Play
 * requires reporting and blocking in apps where players can write to each other.
 *
 * Public chat ('message') is handled here. Private messages and invites are in
 * privateMessages.js, which uses the limits and blocks from this file.
 *
 * Blocks are kept per account, not per character name, so a blocked player can't get
 * around it by dying and choosing a new name. They are in their own collection
 * (blocks/<email>), because player records are often saved as a whole.
 *
 * Reports are saved in the "reports" collection. Read them in the Firebase console.
 */

const crypto = require('crypto');

// ==================== LIMITS (change them here) ====================
// The app has the same two lengths in constants.dart.
const MAX_CHAT_LENGTH = 300;      // letters in a public message
const MAX_PRIVATE_LENGTH = 1000;  // letters in a private message
const MAX_BLOCKED_PLAYERS = 200;  // per player
const MAX_DETAILS_LENGTH = 500;   // extra text in a report

const MAX_NAME_LENGTH = 60;
const REMEMBERED_CHAT_MESSAGES = 500;  // so a report holds what was really written
const PUBLIC_MESSAGES_IN_REPORT = 10;
const PRIVATE_MESSAGES_IN_REPORT = 20;

// The app shows these in the same order (chat_safety.dart).
const REPORT_REASONS = [
  'Harassment or bullying',
  'Hate speech',
  'Threats or violence',
  'Sexual content',
  'Spam or scam',
  'Offensive name or photo',
  'Something else',
];

// The message can be shown to the player.
class ChatError extends Error {}

// Allows `max` uses per account in each period. Counted per account, so
// reconnecting doesn't help.
function createLimit(max, windowMs) {
  const used = new Map(); // email -> { count, resetAt }
  return (email) => {
    const now = Date.now();
    if (used.size > 1000) {
      for (const [key, entry] of used) if (entry.resetAt <= now) used.delete(key);
    }
    let entry = used.get(email);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      used.set(email, entry);
    }
    return ++entry.count <= max;
  };
}

const mayChat = createLimit(5, 10 * 1000);
const maySendPrivate = createLimit(10, 10 * 1000); // private messages and invites
const mayChangeBlocks = createLimit(20, 60 * 1000);
const mayReport = createLimit(10, 60 * 60 * 1000);

const lengthOf = (text) => [...text].length; // an emoji counts as one letter

function readName(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > MAX_NAME_LENGTH) {
    throw new ChatError('That player was not found.');
  }
  return value.trim();
}

// ==================== WHOSE NAME IS IT ====================
const recentChat = []; // { id, from, email, text, time }, oldest first

// The account behind a name: someone who wrote in public chat, a living player, or
// a character that died.
async function findAccount(db, name, messageId) {
  const written = recentChat.find((m) => m.id === messageId && m.from === name);
  if (written) return written.email;

  const living = await db.collection('players').where('displayName', '==', name).limit(1).get();
  if (!living.empty) return living.docs[0].id;

  if (!name.includes('/')) { // "/" would point to another place in the database
    const dead = await db.collection('accountNames').doc(name.toLowerCase()).get();
    if (dead.exists) return dead.data().email;
  }
  throw new ChatError('That player was not found.');
}

// ==================== BLOCKING ====================
const blockLists = new Map(); // email -> [{ email, name }], loaded at login

const blocksRef = (db, email) => db.collection('blocks').doc(email);

async function getBlocks(db, email) {
  if (!blockLists.has(email)) {
    const doc = await blocksRef(db, email).get();
    const saved = doc.exists ? doc.data().players || [] : [];
    // Something may have changed the list while it was loading
    if (!blockLists.has(email)) blockLists.set(email, saved);
  }
  return blockLists.get(email);
}

async function changeBlocks(db, email, change) {
  const ref = blocksRef(db, email);
  const players = await db.runTransaction(async (t) => {
    const doc = await t.get(ref);
    const updated = change(doc.exists ? doc.data().players || [] : []);
    // `emails` is only for finding the lists somebody is on (forgetPlayer)
    t.set(ref, { players: updated, emails: updated.map((p) => p.email) });
    return updated;
  });
  blockLists.set(email, players);
  return players;
}

const includes = (list, email) => list.some((p) => p.email === email);

// True if one of the two players blocked the other.
async function isBlockedBetween(db, emailA, emailB) {
  const [a, b] = await Promise.all([getBlocks(db, emailA), getBlocks(db, emailB)]);
  return includes(a, emailB) || includes(b, emailA);
}

// The app only gets the names
const namesOf = (list) => list.map((p) => p.name);

async function sendBlockedPlayers(db, socket, email) {
  socket.emit('blocked-players', namesOf(await getBlocks(db, email)));
}

async function blockPlayer(db, email, data) {
  if (!mayChangeBlocks(email)) throw new ChatError('Too many requests. Wait a minute and try again.');
  const name = readName(data?.name);
  const target = await findAccount(db, name, data.messageId);
  if (target === email) throw new ChatError("You can't block yourself.");

  const list = await changeBlocks(db, email, (players) => {
    if (players.some((p) => p.email === target && p.name === name)) return players;
    if (players.length >= MAX_BLOCKED_PLAYERS) {
      throw new ChatError(`You can block up to ${MAX_BLOCKED_PLAYERS} players.`);
    }
    return [...players, { email: target, name }];
  });
  return { blocked: namesOf(list) };
}

async function unblockPlayer(db, email, data) {
  if (!mayChangeBlocks(email)) throw new ChatError('Too many requests. Wait a minute and try again.');
  const name = readName(data?.name);
  const list = await changeBlocks(db, email, (players) => players.filter((p) => p.name !== name));
  return { blocked: namesOf(list) };
}

// ==================== PUBLIC CHAT ====================
function sendPublicMessage(io, socket, text) {
  const { email, displayName: from } = socket.data;
  if (!from) throw new ChatError('You need a character name to chat.');
  if (typeof text !== 'string') throw new ChatError('That message could not be sent.');
  const clean = text.replace(/\s+/g, ' ').trim(); // one line, so nobody can fill the screen
  if (!clean) throw new ChatError('Type a message first.');
  if (lengthOf(clean) > MAX_CHAT_LENGTH) {
    throw new ChatError(`Messages can be up to ${MAX_CHAT_LENGTH} characters.`);
  }
  if (!mayChat(email)) throw new ChatError("You're sending messages too fast. Wait a few seconds.");

  const id = crypto.randomUUID();
  recentChat.push({ id, from, email, text: clean, time: new Date().toISOString() });
  if (recentChat.length > REMEMBERED_CHAT_MESSAGES) recentChat.shift();

  for (const other of io.sockets.sockets.values()) {
    const reader = other.data?.email;
    if (!reader || includes(blockLists.get(reader) || [], email)) continue;
    other.emit('chat-message', { id, from, text: clean });
  }
  return {};
}

// ==================== REPORTING ====================
function publicMessagesOf(target, messageId) {
  return recentChat
    .filter((m) => m.email === target)
    .slice(-PUBLIC_MESSAGES_IN_REPORT)
    .map((m) => ({ from: m.from, text: m.text, time: m.time, reported: m.id === messageId }));
}

// The conversation as the server saved it, so nobody can make up what was written.
async function privateMessagesWith(db, email, name, messageId) {
  const inbox = (await db.collection('players').doc(email).get()).data()?.messages || [];
  return inbox
    .filter((m) => m?.type === 'private' && (m.data?.isFromMe ? m.data.to : m.data?.from) === name)
    .slice(-PRIVATE_MESSAGES_IN_REPORT)
    .map((m) => ({
      from: m.data.from || null,
      text: typeof m.data.msg === 'string' ? m.data.msg : `[${m.data.msg?.type || 'other'}]`,
      time: m.timestamp || null,
      reported: String(m.data.id) === messageId,
    }));
}

// data: { name, reason, details, source: 'chat' | 'private' | 'profile', messageId }
async function reportPlayer(db, socket, data) {
  const email = socket.data.email;
  const name = readName(data?.name);
  const { reason, details = '', source, messageId = null } = data;
  if (!REPORT_REASONS.includes(reason)) throw new ChatError('Choose a reason.');
  if (typeof details !== 'string' || lengthOf(details) > MAX_DETAILS_LENGTH) {
    throw new ChatError(`Details can be up to ${MAX_DETAILS_LENGTH} characters.`);
  }
  if (!mayReport(email)) throw new ChatError('You sent many reports. Try again in an hour.');
  const target = await findAccount(db, name, messageId);
  if (target === email) throw new ChatError("You can't report yourself.");

  const reported = (await db.collection('players').doc(target).get()).data();
  await db.collection('reports').add({
    status: 'new',
    createdAt: new Date().toISOString(),
    reason,
    details: details.trim(),
    source: ['chat', 'private', 'profile'].includes(source) ? source : 'profile',
    reportedName: name,
    reportedEmail: target,
    reportedPhotoURL: reported?.photoURL || null,
    reporterName: socket.data.displayName || null,
    reporterEmail: email,
    messages: source === 'private'
      ? await privateMessagesWith(db, email, name, messageId)
      : publicMessagesOf(target, messageId),
  });
  console.log(`[REPORT] ${name} was reported: ${reason}`);
  return {};
}

// ==================== ACCOUNT DELETION ====================
// Removes the account from every block list, and its email from the reports.
async function forgetPlayer(db, email, deleteField) {
  await blocksRef(db, email).delete();
  blockLists.delete(email);
  const lists = await db.collection('blocks').where('emails', 'array-contains', email).get();
  for (const doc of lists.docs) {
    await changeBlocks(db, doc.id, (players) => players.filter((p) => p.email !== email));
  }
  for (const field of ['reportedEmail', 'reporterEmail']) {
    const reports = await db.collection('reports').where(field, '==', email).get();
    await Promise.all(reports.docs.map((doc) => doc.ref.update({ [field]: deleteField })));
  }
}

// ==================== SOCKET ====================
// Every request answers through the ack: { success: true, ... } or { success: false, message }.
function registerChatSafetyHandlers(io, socket, { db }) {
  const answer = (event, action) => socket.on(event, async (data, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {};
    try {
      if (!socket.data.email) throw new ChatError('You are not logged in yet.');
      reply({ success: true, ...(await action(data)) });
    } catch (err) {
      if (!(err instanceof ChatError)) console.error(`[CHAT] ${event} failed:`, err);
      reply({ success: false, message: err instanceof ChatError ? err.message : 'Something went wrong. Please try again.' });
    }
  });

  answer('message', (text) => sendPublicMessage(io, socket, text));
  answer('block-player', (data) => blockPlayer(db, socket.data.email, data));
  answer('unblock-player', (data) => unblockPlayer(db, socket.data.email, data));
  answer('report-player', (data) => reportPlayer(db, socket, data));
}

module.exports = {
  MAX_PRIVATE_LENGTH, MAX_NAME_LENGTH, ChatError, lengthOf, maySendPrivate, isBlockedBetween,
  sendBlockedPlayers, forgetPlayer, registerChatSafetyHandlers,
};
