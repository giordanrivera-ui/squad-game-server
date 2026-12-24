// publicPlayers.js
/**
 * What players may see of each other. The Firebase rules (firestore.rules) don't let
 * the app read player records, because those hold emails, messages and more. The app
 * asks here instead, and gets only what the screen shows.
 *
 * Every lookup answers through the ack: { success: true, ...result } or
 * { success: false, message }.
 */

const admin = require('firebase-admin');
const { getRankTitle } = require('./utils');

const MAX_SEARCH_RESULTS = 50;
const MAX_NAME_LENGTH = 60; // of a name to look up
const HALL_OF_FAME_SIZE = 5;
const RATE_LIMIT = 30; // lookups per connection
const RATE_WINDOW_MS = 10 * 1000;

class LookupError extends Error {}

function getWealthTitle(balance) {
  if (balance <= 800) return 'Destitute';
  if (balance <= 1600) return 'Skint';
  if (balance <= 4500) return 'Poor';
  if (balance <= 12000) return 'Modest';
  if (balance <= 25000) return 'Middle Class';
  if (balance <= 50000) return 'Upper Class';
  if (balance <= 120000) return 'Affluent';
  if (balance <= 250000) return 'Wealthy';
  if (balance <= 500000) return 'Rich';
  if (balance <= 999999) return 'Elite';
  if (balance <= 1999999) return 'Millionaire';
  if (balance <= 999999999) return 'Multi-Millionaire';
  if (balance <= 1999999999) return 'Billionaire';
  if (balance <= 10000000000) return 'Multi-Billionaire';
  return 'Lord';
}

function readName(value) {
  if (typeof value !== 'string' || !value.trim()) throw new LookupError('Enter a name.');
  return value.trim().slice(0, MAX_NAME_LENGTH);
}

// ==================== LOOKUPS ====================
async function searchPlayers(db, data) {
  const from = readName(data?.query).toLowerCase();
  const startingWith = (collection) => db.collection(collection)
    .where('displayNameLower', '>=', from)
    .where('displayNameLower', '<', from + '\uf8ff')
    .limit(MAX_SEARCH_RESULTS)
    .get();

  const [living, dead] = await Promise.all([
    startingWith('players'),
    data.aliveOnly === true ? { docs: [] } : startingWith('deadProfiles'),
  ]);
  return {
    players: [
      ...living.docs.map((doc) => doc.data())
        .filter((p) => p.displayName && p.dead !== true)
        .map((p) => ({ displayName: p.displayName, type: 'alive' })),
      ...dead.docs.map((doc) => ({ displayName: doc.data().displayName, type: 'dead' })),
    ],
  };
}

async function viewPlayer(db, data) {
  const name = readName(data?.displayName);
  let p;
  if (data.isDead === true) {
    // "/" would point to another place in the database
    if (!name.includes('/')) p = (await db.collection('deadProfiles').doc(name.toLowerCase()).get()).data();
  } else {
    p = (await db.collection('players').where('displayName', '==', name).limit(1).get()).docs[0]?.data();
  }
  if (!p) throw new LookupError('Profile not found.');

  const showWeapon = p.showWeapon ?? true;
  const showArmor = p.showArmor ?? true;
  const itemName = (item, visible) => (visible && item?.name ? { name: item.name } : null);
  return {
    profile: {
      displayName: p.displayName,
      photoURL: p.photoURL || null,
      rank: getRankTitle(p.experience || 0),
      wealth: getWealthTitle(p.balance || 0),
      overallPower: p.overallPower || 0,
      showWeapon,
      showArmor,
      weapon: itemName(p.weapon, showWeapon),
      headwear: itemName(p.headwear, showArmor),
      armor: itemName(p.armor, showArmor),
      footwear: itemName(p.footwear, showArmor),
    },
  };
}

async function hallOfFame(db) {
  const [living, dead] = await Promise.all([
    db.collection('players').where('displayName', '!=', null).orderBy('balance', 'desc').limit(10).get(),
    db.collection('deadProfiles').orderBy('balance', 'desc').limit(10).get(),
  ]);
  const entry = (p, isDead) => ({ name: p.displayName || 'Unknown', balance: p.balance || 0, isDead });
  const players = [
    ...living.docs.map((doc) => doc.data()).filter((p) => p.dead !== true).map((p) => entry(p, false)),
    ...dead.docs.map((doc) => entry(doc.data(), true)),
  ];
  const richest = players.sort((a, b) => b.balance - a.balance).slice(0, HALL_OF_FAME_SIZE);
  return { players: richest.map(({ name, isDead }) => ({ name, isDead })) }; // the amounts stay secret
}

async function activeHits(db) {
  const found = await db.collection('hitlist').where('active', '==', true).get();
  const hits = found.docs
    .map((doc) => ({ id: doc.id, target: doc.data().target, reward: doc.data().reward, endTime: doc.data().endTime }))
    .filter((hit) => hit.endTime > Date.now());
  return { hits };
}

// The player's own inbox
async function loadInbox(db, data, email) {
  const p = (await db.collection('players').doc(email).get()).data() || {};
  return {
    messages: p.messages || [],
    readAnnouncementIds: p.readAnnouncementIds || [],
    deletedAnnouncementIds: p.deletedAnnouncementIds || [],
  };
}

// Before the first login: is this name free, and is it a brand-new account?
async function checkName(db, data) {
  if (typeof data?.idToken !== 'string' || !data.idToken) throw new LookupError('Please log in again.');
  let login;
  try {
    login = await admin.auth().verifyIdToken(data.idToken);
  } catch {
    throw new LookupError('Please log in again.');
  }
  if (!login.email || !login.email_verified) throw new LookupError('Please log in again.');

  const name = readName(data.name);
  if (name.includes('/')) throw new LookupError('Names cannot contain "/".');
  const [players, used, own] = await Promise.all([
    db.collection('players').where('displayName', '==', name).get(),
    db.collection('usedNames').doc(name.toLowerCase()).get(),
    db.collection('players').doc(login.email).get(),
  ]);
  return { taken: !players.empty || used.exists, newAccount: !own.exists };
}

// ==================== SOCKET ====================
function registerPublicPlayerHandlers(socket, db) {
  let count = 0;
  let resetAt = 0;

  const answer = (event, lookup, { needsLogin = true } = {}) => {
    socket.on(event, async (data, ack) => {
      if (typeof ack !== 'function') return;
      try {
        if (Date.now() >= resetAt) {
          count = 0;
          resetAt = Date.now() + RATE_WINDOW_MS;
        }
        if (++count > RATE_LIMIT) throw new LookupError('Too many requests. Wait a few seconds and try again.');
        if (needsLogin && !socket.data.email) throw new LookupError('You are not logged in yet.');
        ack({ success: true, ...(await lookup(db, data, socket.data.email)) });
      } catch (err) {
        if (!(err instanceof LookupError)) console.error(`[LOOKUP] ${event} failed:`, err);
        ack({ success: false, message: err instanceof LookupError ? err.message : 'Something went wrong. Please try again.' });
      }
    });
  };

  answer('search-players', searchPlayers);
  answer('view-player', viewPlayer);
  answer('hall-of-fame', hallOfFame);
  answer('active-hits', activeHits);
  answer('load-inbox', loadInbox);
  answer('check-name', checkName, { needsLogin: false });
}

// ==================== EMAILS OF CREW MEMBERS ====================
// The server runs special ops with the members' emails, but nobody else may see them.
function withoutOtherEmails(party, ownEmail) {
  if (!party || typeof party !== 'object') return party;
  const clean = (value) => {
    if (Array.isArray(value)) return value.map(clean);
    if (!value || Object.getPrototypeOf(value) !== Object.prototype) return value;
    return Object.fromEntries(Object.entries(value)
      .filter(([key, v]) => !/email$/i.test(key) || v === ownEmail)
      .map(([key, v]) => [key, clean(v)]));
  };
  return clean(party);
}

// Call once per connection: covers everything sent to this player, also in code added later.
function hideEmailsInCrew(socket) {
  const originalEmit = socket.emit.bind(socket);
  const hide = (data) => {
    for (const key of ['activeSpecialOperationParty', 'party']) {
      if (data?.[key]) data = { ...data, [key]: withoutOtherEmails(data[key], socket.data.email) };
    }
    return data;
  };
  socket.emit = (event, data, ...rest) => {
    if (data === undefined && rest.length === 0) return originalEmit(event);
    if (event === 'init') data = { ...data, player: hide(data.player) };
    return originalEmit(event, hide(data), ...rest);
  };
}

module.exports = { registerPublicPlayerHandlers, hideEmailsInCrew };
