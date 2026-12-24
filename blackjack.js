// blackjack.js
/**
 * Blackjack tables: one per location, stored in blackjackTables/<location>.
 *
 * - A table with no owner can be claimed (free) by any player who is in that location.
 * - The owner keeps it until they release it or die; then it has no owner again.
 *   Releasing pays them the money in it. On death that money is gone (like the
 *   money in the player's own balance).
 * - Each table has its own balance, starting at $0. Only the owner can put money
 *   in or take it out, and only while in that location.
 * - Other players can play against the table (see blackjackGame.js). Whoever wins
 *   its last money becomes the owner.
 *
 * - The owner can set the highest bet allowed per game. A new owner starts without one.
 *
 * Table doc: { ownerEmail, ownerName, claimedAt, balance, reserved, maxBet }
 *   maxBet: the owner's limit per game; missing or null = no limit
 *   reserved: money set aside for games being played (not part of balance)
 */

const { logTransaction, getAvailableBalance, prepareForClient } = require('./utils');
const { BlackjackError, tableRef, gameRef, gameView, startGame, continueGame, report } = require('./blackjackGame');

// A table without an owner.
const NO_OWNER = { ownerEmail: null, ownerName: null, claimedAt: null, balance: 0, reserved: 0, maxBet: null };

// The table where the player is now. Never says who the owner is.
async function getTable(db, email) {
  const pDoc = await db.collection('players').doc(email).get();
  const location = pDoc.data()?.location;
  if (!location) throw new BlackjackError('Your location was not found.');
  const table = (await tableRef(db, location).get()).data();
  const game = (await gameRef(db, email).get()).data();
  const isMine = table?.ownerEmail === email;
  return {
    location,
    // Only tells the app that there is an owner. The real name stays on the server.
    ownerName: table?.ownerEmail ? 'another player' : null,
    isMine,
    // The owner's money. Others can bet up to this, or up to maxBet if that is lower.
    balance: table?.ownerEmail ? table.balance || 0 : 0,
    maxBet: table?.ownerEmail ? table.maxBet || null : null,
    ...(isMine && { inPlay: table.reserved || 0 }),
    game: game ? gameView(game) : null, // the game this player is in the middle of
  };
}

async function claimTable(db, email, location, locations) {
  if (!locations.includes(location)) throw new BlackjackError('There is no blackjack table here.');
  await db.runTransaction(async (t) => {
    const pDoc = await t.get(db.collection('players').doc(email));
    const table = (await t.get(tableRef(db, location))).data();
    const p = pDoc.data();
    if (!p || p.dead || !p.displayName) throw new BlackjackError('You cannot claim a table right now.');
    if (p.location !== location) throw new BlackjackError(`You are no longer in ${location}.`);
    if (table?.ownerEmail) throw new BlackjackError('This table already has an owner.');
    t.set(tableRef(db, location), { ownerEmail: email, ownerName: p.displayName, claimedAt: Date.now(), balance: 0, reserved: 0 });
  });
}

// Moves money between the owner and their table. Returns the player's new data
// and the transaction as shown in their history.
async function moveTableMoney(db, socket, email, { location, action, amount } = {}, locations) {
  if (!locations.includes(location)) throw new BlackjackError('There is no blackjack table here.');
  if (action !== 'deposit' && action !== 'withdraw') throw new BlackjackError('Invalid request.');
  if (!Number.isSafeInteger(amount) || amount < 1) throw new BlackjackError('Enter a whole dollar amount of at least $1.');

  const playerRef = db.collection('players').doc(email);
  const deposit = action === 'deposit';
  const change = deposit ? -amount : amount; // for the player
  const description = `Blackjack Table ${deposit ? 'Deposit' : 'Withdrawal'} (${location})`;

  const player = await db.runTransaction(async (t) => {
    const p = (await t.get(playerRef)).data();
    const table = (await t.get(tableRef(db, location))).data();
    if (!p || p.dead) throw new BlackjackError('You cannot do that right now.');
    if (table?.ownerEmail !== email) throw new BlackjackError('You do not own this table.');
    if (p.location !== location) throw new BlackjackError(`You are no longer in ${location}.`);
    const tableBalance = table.balance || 0;
    if (deposit && getAvailableBalance(p) < amount) throw new BlackjackError("You don't have that much money available.");
    if (!deposit && tableBalance < amount) throw new BlackjackError("The table doesn't have that much money.");

    await logTransaction(socket, change, description, p, playerRef, t);
    p.balance = (p.balance || 0) + change;
    t.update(playerRef, { balance: p.balance });
    t.update(tableRef(db, location), { balance: tableBalance - change });
    return p;
  });

  return {
    player,
    entry: { amount: change, description, balanceAfter: Math.round(player.balance), timestamp: Date.now() },
  };
}

// maxBet: whole dollars, or null for no limit. Games already going are not affected.
async function setMaxBet(db, email, { location, maxBet } = {}, locations) {
  if (!locations.includes(location)) throw new BlackjackError('There is no blackjack table here.');
  if (maxBet !== null && (!Number.isSafeInteger(maxBet) || maxBet < 1)) {
    throw new BlackjackError('Enter a whole dollar amount of at least $1.');
  }
  await db.runTransaction(async (t) => {
    const p = (await t.get(db.collection('players').doc(email))).data();
    const table = (await t.get(tableRef(db, location))).data();
    if (!p || p.dead) throw new BlackjackError('You cannot do that right now.');
    if (table?.ownerEmail !== email) throw new BlackjackError('You do not own this table.');
    if (p.location !== location) throw new BlackjackError(`You are no longer in ${location}.`);
    t.update(tableRef(db, location), { maxBet });
  });
}

// The owner gives up the table and gets the money in it back. Not while someone is
// playing against it, because that game still has to be paid from the table.
// Returns the player's new data and the transaction for their history (null if the
// table was empty).
async function releaseTable(db, socket, email, { location } = {}, locations) {
  if (!locations.includes(location)) throw new BlackjackError('There is no blackjack table here.');
  const playerRef = db.collection('players').doc(email);
  const description = `Blackjack Table Released (${location})`;

  const { player, amount } = await db.runTransaction(async (t) => {
    const p = (await t.get(playerRef)).data();
    const table = (await t.get(tableRef(db, location))).data();
    if (!p || p.dead) throw new BlackjackError('You cannot do that right now.');
    if (table?.ownerEmail !== email) throw new BlackjackError('You do not own this table.');
    if (p.location !== location) throw new BlackjackError(`You are no longer in ${location}.`);
    if (table.reserved > 0) {
      throw new BlackjackError('Someone is playing at your table. You can release it when their game ends.');
    }

    const tableBalance = table.balance || 0;
    if (tableBalance > 0) {
      await logTransaction(socket, tableBalance, description, p, playerRef, t);
      p.balance = (p.balance || 0) + tableBalance;
      t.update(playerRef, { balance: p.balance });
    }
    t.update(tableRef(db, location), NO_OWNER);
    return { player: p, amount: tableBalance };
  });

  return {
    player,
    entry: amount > 0
      ? { amount, description, balanceAfter: Math.round(player.balance), timestamp: Date.now() }
      : null,
  };
}

// Called when a player dies.
async function releaseTablesOf(db, email, io = null) {
  const owned = await db.collection('blackjackTables').where('ownerEmail', '==', email).get();
  for (const doc of owned.docs) {
    await doc.ref.update(NO_OWNER);
    if (io) io.emit('blackjack-table-changed', { location: doc.id });
  }
}

function registerBlackjackHandlers(io, socket, { db, locations }) {
  const sendTable = async () => {
    const email = socket.data.email;
    if (!email) return;
    try {
      socket.emit('blackjack-table', await getTable(db, email));
    } catch (err) {
      if (!(err instanceof BlackjackError)) console.error('[BLACKJACK] Loading the table failed:', err);
      socket.emit('blackjack-table', { error: true });
    }
  };

  // Tells the player why it failed, and shows them the table as it is now.
  const fail = async (err, fallback) => {
    if (!(err instanceof BlackjackError)) console.error('[BLACKJACK]', fallback, err);
    socket.emit('blackjack-error', { message: err instanceof BlackjackError ? err.message : fallback });
    await sendTable();
  };

  socket.on('blackjack-table-request', sendTable);

  socket.on('blackjack-money', async (data) => {
    const email = socket.data.email;
    if (!email) return;
    try {
      const { player, entry } = await moveTableMoney(db, socket, email, data ?? {}, locations);
      socket.emit('update-stats', prepareForClient(player));
      socket.emit('new-transaction', entry);
      await sendTable();
    } catch (err) {
      await fail(err, 'Could not move the money. Please try again.');
    }
  });

  socket.on('blackjack-max-bet', async (data) => {
    const email = socket.data.email;
    if (!email) return;
    try {
      await setMaxBet(db, email, data ?? {}, locations);
      io.emit('blackjack-table-changed', { location: data.location }); // everyone looking at it, including the owner
    } catch (err) {
      await fail(err, 'Could not change the max bet. Please try again.');
    }
  });

  socket.on('blackjack-release', async (data) => {
    const email = socket.data.email;
    if (!email) return;
    try {
      const { player, entry } = await releaseTable(db, socket, email, data ?? {}, locations);
      socket.emit('update-stats', prepareForClient(player));
      if (entry) socket.emit('new-transaction', entry);
      io.emit('blackjack-table-changed', { location: data.location }); // everyone looking at it, including this player
    } catch (err) {
      await fail(err, 'Could not release the table. Please try again.');
    }
  });

  socket.on('blackjack-bet', async (data) => {
    const email = socket.data.email;
    if (!email) return;
    try {
      report(io, db, email, await startGame(db, email, data ?? {}, locations));
    } catch (err) {
      await fail(err, 'Could not start the game. Please try again.');
    }
  });

  socket.on('blackjack-move', async (data) => {
    const email = socket.data.email;
    if (!email) return;
    try {
      const played = await continueGame(db, email, data ?? {});
      report(io, db, email, played);
      if (!played) await sendTable();
    } catch (err) {
      await fail(err, 'Could not play your turn. Please try again.');
    }
  });

  socket.on('blackjack-claim', async (data) => {
    const email = socket.data.email;
    if (!email) return;
    const location = data?.location;
    try {
      await claimTable(db, email, location, locations);
      io.emit('blackjack-table-changed', { location }); // everyone looking at it, including this player
    } catch (err) {
      await fail(err, 'Could not claim the table. Please try again.');
    }
  });
}

module.exports = { registerBlackjackHandlers, getTable, claimTable, moveTableMoney, setMaxBet, releaseTable, releaseTablesOf };
