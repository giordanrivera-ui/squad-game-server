// squads.js
/**
 * Squads: five fixed squads (squad1 … squad5), stored in squads/<id>.
 *
 * - A squad with no leader and no assistant is VACANT. Any player who is not in
 *   another squad can claim it and becomes its Squad Leader. Members it still has
 *   and its bank stay.
 * - The Squad Leader and the Assistant Squad Leader can rename the squad, change
 *   its tagline and invite players (the invite is sent as a private message).
 * - The Squad Leader can promote a member to Assistant Squad Leader, and can
 *   kick any member (including the assistant) out of the squad.
 * - Any member can deposit their own money into the squad bank; only the Squad
 *   Leader can withdraw from it (into their own balance).
 * - Any member can leave. If the leader leaves, the assistant takes over; if there
 *   is no assistant, the squad disbands and becomes vacant again.
 * - A player who dies is out of their squad, so their next character isn't in it.
 *   If the leader dies, the assistant is told to assume command, and is the leader
 *   once they do. With no assistant the squad becomes vacant, but keeps its members.
 *   Whoever claims it first gets it, and that can be the dead leader's new character.
 *
 * Squad doc: { name, tagline, leaderEmail, leaderName, assistantEmail, assistantName,
 *              bank, members: [{ email, displayName }], createdAt,
 *              fallenLeaderName (the leader who died, until there is a new one) }
 * Player doc: squadId (the squad they belong to, or null)
 * Invites:   squadInvites/<squadId>|<inviteeEmail>
 */

const { logTransaction, prepareForClient, getAvailableBalance, frozenMoneyNote } = require('./utils.js');

const SQUAD_IDS = ['squad1', 'squad2', 'squad3', 'squad4', 'squad5'];
const MAX_SQUAD_MEMBERS = 20;          // including the leader
const SQUAD_NAME_MIN = 3;
const SQUAD_NAME_MAX = 24;
const SQUAD_TAGLINE_MAX = 60;

function defaultSquad(squadId) {
  const n = SQUAD_IDS.indexOf(squadId) + 1;
  return {
    name: `Squad ${n}`,
    tagline: '',
    leaderEmail: null,
    leaderName: null,
    assistantEmail: null,
    assistantName: null,
    bank: 0,
    members: [],
    createdAt: null,
    fallenLeaderName: null,
  };
}

const squadRef = (db, squadId) => db.collection('squads').doc(squadId);
const inviteId = (squadId, email) => `${squadId}|${email}`;
const readSquad = (doc, squadId) => (doc.exists ? { ...defaultSquad(squadId), ...doc.data() } : defaultSquad(squadId));
const isSquadId = (id) => typeof id === 'string' && SQUAD_IDS.includes(id);

// The player's role in a squad: 'leader', 'assistant', 'member' or null.
function roleOf(squad, email) {
  if (!email || !squad) return null;
  if (squad.leaderEmail === email) return 'leader';
  if (squad.assistantEmail === email) return 'assistant';
  return (squad.members || []).some(m => m.email === email) ? 'member' : null;
}
const canManage = (role) => role === 'leader' || role === 'assistant';

const isVacant = (s) => !s.leaderEmail && !s.assistantEmail;
// The leader died and the assistant has not assumed command yet.
const isAwaitingCommand = (s) => !s.leaderEmail && !!s.assistantEmail;

// Dead players, and new characters without a name, can't use squads.
function checkAlive(p) {
  if (p.dead || !p.displayName) throw new SquadError('You cannot do that right now.');
}

class SquadError extends Error {}

// What every player may see about a squad (no email addresses).
function publicSquad(squadId, s) {
  return {
    id: squadId,
    name: s.name,
    tagline: s.tagline || '',
    leaderName: s.leaderName || null,
    vacant: isVacant(s),
    awaitingCommand: isAwaitingCommand(s),
    memberCount: (s.members || []).length,
  };
}

// What members see about their own squad.
function memberSquad(squadId, s, viewerEmail) {
  return {
    ...publicSquad(squadId, s),
    assistantName: s.assistantName || null,
    bank: s.bank || 0,
    myRole: roleOf(s, viewerEmail),
    members: (s.members || []).map(m => ({
      displayName: m.displayName,
      role: m.email === s.leaderEmail ? 'leader' : m.email === s.assistantEmail ? 'assistant' : 'member',
    })),
  };
}

async function findPlayerByName(db, displayName) {
  if (typeof displayName !== 'string' || !displayName) return null;
  const q = await db.collection('players').where('displayName', '==', displayName).limit(1).get();
  return q.empty ? null : { email: q.docs[0].id, data: q.docs[0].data() };
}

// ==================== READ ====================
async function getSquadsView(db, email) {
  const docs = await Promise.all(SQUAD_IDS.map(id => squadRef(db, id).get()));
  const squads = SQUAD_IDS.map((id, i) => [id, readSquad(docs[i], id)]);
  const mine = squads.find(([, s]) => roleOf(s, email));
  return {
    squads: squads.map(([id, s]) => publicSquad(id, s)),
    mySquad: mine ? memberSquad(mine[0], mine[1], email) : null,
    limits: { maxMembers: MAX_SQUAD_MEMBERS, nameMin: SQUAD_NAME_MIN, nameMax: SQUAD_NAME_MAX, taglineMax: SQUAD_TAGLINE_MAX },
  };
}

// ==================== ACTIONS (each one transaction) ====================
async function claimSquad(db, email, squadId) {
  if (!isSquadId(squadId)) throw new SquadError('That squad does not exist.');
  const playerRef = db.collection('players').doc(email);
  await db.runTransaction(async (t) => {
    const sDoc = await t.get(squadRef(db, squadId));
    const pDoc = await t.get(playerRef);
    if (!pDoc.exists) throw new SquadError('Your player profile was not found.');
    const p = pDoc.data();
    checkAlive(p);
    const s = readSquad(sDoc, squadId);
    // Members of a vacant squad can claim their own squad
    if (p.squadId && !(p.squadId === squadId && roleOf(s, email))) {
      throw new SquadError('You are already in a squad. Leave it before claiming another.');
    }
    if (s.leaderEmail) throw new SquadError(`${s.name} already has a Squad Leader.`);
    if (!isVacant(s)) throw new SquadError(`${s.assistantName} is taking command of ${s.name}.`);

    t.set(squadRef(db, squadId), {
      ...s,
      leaderEmail: email,
      leaderName: p.displayName,
      members: [{ email, displayName: p.displayName }, ...(s.members || []).filter(m => m.email !== email)],
      createdAt: Date.now(),
      fallenLeaderName: null,
    });
    t.update(playerRef, { squadId });
  });
  return 'You are now the Squad Leader!';
}

// The assistant takes over from a leader who died.
async function assumeCommand(db, email) {
  let squadName;
  await db.runTransaction(async (t) => {
    const p = (await t.get(db.collection('players').doc(email))).data();
    if (!p || !isSquadId(p.squadId)) throw new SquadError('You are not in a squad.');
    checkAlive(p);
    const s = readSquad(await t.get(squadRef(db, p.squadId)), p.squadId);
    if (!isAwaitingCommand(s) || roleOf(s, email) !== 'assistant') {
      throw new SquadError('There is no command to assume.');
    }
    squadName = s.name;
    t.set(squadRef(db, p.squadId), {
      ...s,
      leaderEmail: s.assistantEmail,
      leaderName: s.assistantName,
      assistantEmail: null,
      assistantName: null,
      fallenLeaderName: null,
    });
  });
  return `You are now the Squad Leader of ${squadName}!`;
}

// Takes a dead player out of their squad. Called on death, and again on respawn as
// a safety net. Looks through every squad, not only the player's squadId.
async function removeDeadPlayer(db, email, io = null) {
  const awaiting = await db.runTransaction(async (t) => {
    const playerRef = db.collection('players').doc(email);
    const p = (await t.get(playerRef)).data();
    const squads = [];
    for (const id of SQUAD_IDS) squads.push([id, readSquad(await t.get(squadRef(db, id)), id)]);

    let changed = null;
    for (const [id, s] of squads) {
      const role = roleOf(s, email);
      if (!role) continue;
      const update = { ...s, members: (s.members || []).filter(m => m.email !== email) };
      if (role === 'leader') {
        Object.assign(update, {
          leaderEmail: null,
          leaderName: null,
          fallenLeaderName: s.leaderName,
        });
      } else if (role === 'assistant') {
        Object.assign(update, { assistantEmail: null, assistantName: null });
      }
      t.set(squadRef(db, id), update);
      changed = update;
    }
    if (p?.squadId) t.update(playerRef, { squadId: null });
    return changed;
  });
  if (!awaiting || !io) return;

  io.emit('squads-changed');
  if (!isAwaitingCommand(awaiting)) return;
  for (const s of io.sockets?.sockets?.values() ?? []) {
    if (s.data?.email === awaiting.assistantEmail) s.emit('squad-command-needed', commandNeeded(awaiting));
  }
}

const commandNeeded = (s) => ({ squadName: s.name, fallenLeaderName: s.fallenLeaderName });

// On login: the leader may have died while the assistant was offline.
async function sendCommandNeeded(db, socket, email, squadId) {
  if (!isSquadId(squadId)) return;
  const s = readSquad(await squadRef(db, squadId).get(), squadId);
  if (isAwaitingCommand(s) && s.assistantEmail === email) socket.emit('squad-command-needed', commandNeeded(s));
}

async function updateSquadDetails(db, email, { name, tagline }) {
  await db.runTransaction(async (t) => {
    const pDoc = await t.get(db.collection('players').doc(email));
    const squadId = pDoc.exists ? pDoc.data().squadId : null;
    if (!isSquadId(squadId)) throw new SquadError('You are not in a squad.');
    const sDoc = await t.get(squadRef(db, squadId));
    const s = readSquad(sDoc, squadId);
    if (!canManage(roleOf(s, email))) throw new SquadError('Only the Squad Leader and Assistant Squad Leader can do that.');

    const update = {};
    if (name !== undefined) {
      const clean = typeof name === 'string' ? name.trim().replace(/\s+/g, ' ') : '';
      if (clean.length < SQUAD_NAME_MIN || clean.length > SQUAD_NAME_MAX) {
        throw new SquadError(`Squad names must be ${SQUAD_NAME_MIN}–${SQUAD_NAME_MAX} characters.`);
      }
      // Names must be unique among the squads.
      for (const otherId of SQUAD_IDS) {
        if (otherId === squadId) continue;
        const other = readSquad(await t.get(squadRef(db, otherId)), otherId);
        if (other.name.toLowerCase() === clean.toLowerCase()) throw new SquadError('Another squad already uses that name.');
      }
      update.name = clean;
    }
    if (tagline !== undefined) {
      const clean = typeof tagline === 'string' ? tagline.trim().replace(/\s+/g, ' ') : '';
      if (clean.length > SQUAD_TAGLINE_MAX) throw new SquadError(`Taglines can be at most ${SQUAD_TAGLINE_MAX} characters.`);
      update.tagline = clean;
    }
    if (Object.keys(update).length === 0) throw new SquadError('Nothing to change.');
    t.set(squadRef(db, squadId), { ...s, ...update });
  });
  return 'Squad updated.';
}

async function promoteToAssistant(db, email, memberName) {
  await db.runTransaction(async (t) => {
    const pDoc = await t.get(db.collection('players').doc(email));
    const squadId = pDoc.exists ? pDoc.data().squadId : null;
    if (!isSquadId(squadId)) throw new SquadError('You are not in a squad.');
    const s = readSquad(await t.get(squadRef(db, squadId)), squadId);
    if (roleOf(s, email) !== 'leader') throw new SquadError('Only the Squad Leader can promote members.');
    const member = (s.members || []).find(m => m.displayName === memberName);
    if (!member) throw new SquadError('That player is not in your squad.');
    if (member.email === email) throw new SquadError('You are already the Squad Leader.');
    if (member.email === s.assistantEmail) throw new SquadError(`${memberName} is already the Assistant Squad Leader.`);
    t.set(squadRef(db, squadId), { ...s, assistantEmail: member.email, assistantName: member.displayName });
  });
  return `${memberName} is now the Assistant Squad Leader.`;
}

async function kickMember(db, email, memberName) {
  await db.runTransaction(async (t) => {
    const pDoc = await t.get(db.collection('players').doc(email));
    const squadId = pDoc.exists ? pDoc.data().squadId : null;
    if (!isSquadId(squadId)) throw new SquadError('You are not in a squad.');
    const s = readSquad(await t.get(squadRef(db, squadId)), squadId);
    if (roleOf(s, email) !== 'leader') throw new SquadError('Only the Squad Leader can kick members.');
    const member = (s.members || []).find(m => m.displayName === memberName);
    if (!member) throw new SquadError('That player is not in your squad.');
    if (member.email === email) throw new SquadError('You cannot kick yourself. Use Leave Squad instead.');

    const update = { ...s, members: s.members.filter(m => m.email !== member.email) };
    if (member.email === s.assistantEmail) { update.assistantEmail = null; update.assistantName = null; }
    t.set(squadRef(db, squadId), update);
    t.update(db.collection('players').doc(member.email), { squadId: null });
  });
  return `${memberName} was kicked from the squad.`;
}

// Moves money from the player's balance into their squad's bank (one transaction).
// Returns { message, player } with the player's updated data.
async function depositToSquadBank(db, socket, email, amount) {
  if (!Number.isSafeInteger(amount) || amount < 1) throw new SquadError('Enter a whole dollar amount of at least $1.');
  const playerRef = db.collection('players').doc(email);
  let player, squadName;
  await db.runTransaction(async (t) => {
    const pDoc = await t.get(playerRef);
    if (!pDoc.exists) throw new SquadError('Your player profile was not found.');
    const p = pDoc.data();
    checkAlive(p);
    if (!isSquadId(p.squadId)) throw new SquadError('You are not in a squad.');
    const s = readSquad(await t.get(squadRef(db, p.squadId)), p.squadId);
    if (!roleOf(s, email)) throw new SquadError('You are not in a squad.');
    // Frozen crime money can't be hidden in the bank
    if (getAvailableBalance(p) < amount) throw new SquadError(`You don't have that much money${frozenMoneyNote(p, amount)}.`);

    squadName = s.name;
    await logTransaction(socket, -amount, `Squad Bank Deposit (${s.name})`, p, playerRef, t);
    p.balance = (p.balance || 0) - amount;
    t.update(playerRef, { balance: p.balance });
    t.set(squadRef(db, p.squadId), { ...s, bank: (s.bank || 0) + amount });
    player = p;
  });
  return { message: `Deposited $${amount.toLocaleString('en-US')} into the ${squadName} bank.`, player, amount, squadName };
}

// Squad Leader only: moves money from the squad bank into the leader's balance.
// Returns { message, player, amount, squadName } with the leader's updated data.
async function withdrawFromSquadBank(db, socket, email, amount) {
  if (!Number.isSafeInteger(amount) || amount < 1) throw new SquadError('Enter a whole dollar amount of at least $1.');
  const playerRef = db.collection('players').doc(email);
  let player, squadName;
  await db.runTransaction(async (t) => {
    const pDoc = await t.get(playerRef);
    if (!pDoc.exists) throw new SquadError('Your player profile was not found.');
    const p = pDoc.data();
    checkAlive(p);
    if (!isSquadId(p.squadId)) throw new SquadError('You are not in a squad.');
    const s = readSquad(await t.get(squadRef(db, p.squadId)), p.squadId);
    if (roleOf(s, email) !== 'leader') throw new SquadError('Only the Squad Leader can withdraw from the squad bank.');
    if ((s.bank || 0) < amount) throw new SquadError("The squad bank doesn't have that much money.");

    squadName = s.name;
    await logTransaction(socket, amount, `Squad Bank Withdrawal (${s.name})`, p, playerRef, t);
    p.balance = (p.balance || 0) + amount;
    t.update(playerRef, { balance: p.balance });
    t.set(squadRef(db, p.squadId), { ...s, bank: (s.bank || 0) - amount });
    player = p;
  });
  return { message: `Withdrew $${amount.toLocaleString('en-US')} from the ${squadName} bank.`, player, amount, squadName };
}

async function leaveSquad(db, email) {
  let message = 'You left the squad.';
  await db.runTransaction(async (t) => {
    const playerRef = db.collection('players').doc(email);
    const pDoc = await t.get(playerRef);
    const squadId = pDoc.exists ? pDoc.data().squadId : null;
    if (!isSquadId(squadId)) throw new SquadError('You are not in a squad.');
    const s = readSquad(await t.get(squadRef(db, squadId)), squadId);
    const role = roleOf(s, email);
    const remaining = (s.members || []).filter(m => m.email !== email);

    if (role === 'leader' && !s.assistantEmail) {
      // No one to take over: the squad disbands and becomes vacant again.
      for (const m of remaining) t.update(db.collection('players').doc(m.email), { squadId: null });
      t.set(squadRef(db, squadId), { ...defaultSquad(squadId), bank: s.bank || 0 });
      message = 'You left the squad. With no Assistant Squad Leader to take over, the squad has disbanded and is vacant.';
    } else if (role === 'leader') {
      // The assistant becomes the new Squad Leader.
      t.set(squadRef(db, squadId), {
        ...s,
        leaderEmail: s.assistantEmail,
        leaderName: s.assistantName,
        assistantEmail: null,
        assistantName: null,
        members: remaining,
      });
      message = `You left the squad. ${s.assistantName} is now the Squad Leader.`;
    } else {
      const update = { ...s, members: remaining };
      if (role === 'assistant') { update.assistantEmail = null; update.assistantName = null; }
      t.set(squadRef(db, squadId), update);
    }
    t.update(playerRef, { squadId: null });
  });
  return message;
}

// Checks an invite before the private message is sent, and records it.
// Returns { ok: true, squadId, squadName } or { ok: false, message }.
async function recordSquadInvite(db, { inviterEmail, inviterData, inviteeEmail, inviteeData }) {
  const squadId = inviterData?.squadId;
  if (!isSquadId(squadId)) return { ok: false, message: 'You are not in a squad.' };
  const s = readSquad(await squadRef(db, squadId).get(), squadId);
  if (!canManage(roleOf(s, inviterEmail))) return { ok: false, message: 'Only the Squad Leader and Assistant Squad Leader can invite players.' };
  if (inviteeEmail === inviterEmail) return { ok: false, message: 'You cannot invite yourself.' };
  if (inviteeData?.squadId) return { ok: false, message: `${inviteeData.displayName || 'That player'} is already in a squad.` };
  if ((s.members || []).length >= MAX_SQUAD_MEMBERS) return { ok: false, message: `Your squad is full (${MAX_SQUAD_MEMBERS} members).` };

  await db.collection('squadInvites').doc(inviteId(squadId, inviteeEmail)).set({
    squadId,
    inviteeEmail,
    inviterEmail,
    squadCreatedAt: s.createdAt ?? null, // invites stop working if the squad disbands
    createdAt: Date.now(),
  });
  return { ok: true, squadId, squadName: s.name };
}

async function acceptSquadInvite(db, email, displayName, squadId) {
  if (!isSquadId(squadId)) throw new SquadError('That squad does not exist.');
  const playerRef = db.collection('players').doc(email);
  const invRef = db.collection('squadInvites').doc(inviteId(squadId, email));
  let squadName = '';
  await db.runTransaction(async (t) => {
    const sDoc = await t.get(squadRef(db, squadId));
    const pDoc = await t.get(playerRef);
    const iDoc = await t.get(invRef);
    if (!pDoc.exists) throw new SquadError('Your player profile was not found.');
    checkAlive(pDoc.data());
    const s = readSquad(sDoc, squadId);
    squadName = s.name;
    const inv = iDoc.exists ? iDoc.data() : null;
    if (isVacant(s) || !inv || (inv.squadCreatedAt ?? null) !== (s.createdAt ?? null)) {
      throw new SquadError('This invite is no longer valid. Ask the squad to invite you again.');
    }
    if (pDoc.data().squadId) throw new SquadError('You are already in a squad.');
    if ((s.members || []).length >= MAX_SQUAD_MEMBERS) throw new SquadError(`${s.name} is full.`);

    t.set(squadRef(db, squadId), { ...s, members: [...(s.members || []), { email, displayName }] });
    t.update(playerRef, { squadId });
    t.delete(invRef);
  });
  return `You joined ${squadName}!`;
}

async function declineSquadInvite(db, email, squadId) {
  if (!isSquadId(squadId)) throw new SquadError('That squad does not exist.');
  await db.collection('squadInvites').doc(inviteId(squadId, email)).delete();
  return 'You declined the invitation.';
}

// ==================== SOCKET HANDLERS ====================
function registerSquadHandlers(io, socket, { db }) {
  const sendView = async (s = socket) => {
    if (!s.data.email) return;
    s.emit('squads-data', await getSquadsView(db, s.data.email));
  };

  // Runs an action, reports the result, and tells everyone the squads changed.
  const run = (action, fn) => async (data) => {
    const email = socket.data.email;
    if (!email) return;
    try {
      const result = await fn(email, socket.data.displayName, data || {});
      const message = typeof result === 'string' ? result : result.message;
      if (typeof result === 'object' && typeof result.after === 'function') result.after();
      socket.emit('squad-result', { action, success: true, message, squadId: data?.squadId });
      io.emit('squads-changed');
    } catch (err) {
      if (!(err instanceof SquadError)) console.error(`[SQUADS] ${action} failed:`, err);
      socket.emit('squad-result', {
        action,
        success: false,
        message: err instanceof SquadError ? err.message : 'Something went wrong. Please try again.',
        squadId: data?.squadId,
      });
    }
    await sendView().catch(() => {});
  };

  socket.on('squads-request', () => sendView().catch(err => console.error('[SQUADS] view failed:', err)));
  socket.on('squad-claim', run('claim', (email, name, d) => claimSquad(db, email, d.squadId)));
  socket.on('squad-assume-command', run('assume', (email) => assumeCommand(db, email)));
  socket.on('squad-update', run('update', (email, name, d) => updateSquadDetails(db, email, { name: d.name, tagline: d.tagline })));
  socket.on('squad-promote', run('promote', (email, name, d) => promoteToAssistant(db, email, d.memberName)));
  socket.on('squad-kick', run('kick', (email, name, d) => kickMember(db, email, d.memberName)));
  socket.on('squad-leave', run('leave', (email) => leaveSquad(db, email)));
  // Deposit / withdraw: the app also gets the new balance and a transaction entry.
  const bankAction = (fn, sign, label) => async (email, name, d) => {
    const r = await fn(db, socket, email, Number(d.amount));
    return {
      message: r.message,
      after: () => {
        socket.emit('update-stats', prepareForClient(r.player));
        socket.emit('new-transaction', {
          amount: sign * r.amount,
          description: `${label} (${r.squadName})`,
          balanceAfter: Math.round(r.player.balance),
          timestamp: Date.now(),
        });
      },
    };
  };
  socket.on('squad-deposit', run('deposit', bankAction(depositToSquadBank, -1, 'Squad Bank Deposit')));
  socket.on('squad-withdraw', run('withdraw', bankAction(withdrawFromSquadBank, 1, 'Squad Bank Withdrawal')));
  socket.on('squad-accept-invite', run('accept', (email, name, d) => acceptSquadInvite(db, email, name, d.squadId)));
  socket.on('squad-decline-invite', run('decline', (email, name, d) => declineSquadInvite(db, email, d.squadId)));
}

module.exports = {
  SQUAD_IDS,
  MAX_SQUAD_MEMBERS,
  SquadError,
  getSquadsView,
  claimSquad,
  assumeCommand,
  removeDeadPlayer,
  sendCommandNeeded,
  updateSquadDetails,
  promoteToAssistant,
  kickMember,
  depositToSquadBank,
  withdrawFromSquadBank,
  leaveSquad,
  recordSquadInvite,
  acceptSquadInvite,
  declineSquadInvite,
  registerSquadHandlers,
};
