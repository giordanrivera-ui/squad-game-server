// blackjackGame.js
/**
 * Playing blackjack against a table owned by another player.
 *
 * - The player bets up to what the table can pay, and no more than the owner's max bet
 *   if there is one. The bet leaves their balance and
 *   the table sets the same amount aside, so the owner can't withdraw it mid-game.
 * - Win: the player gets double the bet. Tie: the bet back. Loss: the table keeps it.
 * - A player whose win leaves the table with nothing becomes its owner.
 * - Hit or stand; the dealer draws to 17. Two cards worth 21 beat any other 21.
 * - A player who doesn't choose in time stands automatically.
 * - A win with a big bet may be heard by a few other online players ("Big winner").
 *
 * Cards are drawn at the moment they are shown (the dealer's second card too), so no
 * hidden card is ever stored or sent.
 *
 * Game doc: blackjackGames/<email>, deleted when the game ends.
 *   { id, location, tableClaimedAt, displayName, bet, player, dealer, expiresAt }
 * Table doc: reserved = money set aside for games being played.
 */

const crypto = require('crypto');
const { logTransaction, getAvailableBalance, prepareForClient } = require('./utils');

const TURN_MS = 2 * 60 * 1000;   // time to choose before standing automatically
const DEALER_STANDS_AT = 17;
const RETRY_MS = 30 * 1000;

// "Big winner" notification
const BIG_WIN_MIN_BET = 100000;  // the bet, not the payout
const BIG_WIN_CHANCE = 0.8;
const BIG_WIN_MAX_PLAYERS = 4;   // 1 to this many players hear about it
const BIG_WIN_MESSAGE = 'You hear cheering at the blackjack table. It looks like someone has won big';

const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const DECK = ['♠', '♥', '♦', '♣'].flatMap(suit => RANKS.map(rank => rank + suit));

class BlackjackError extends Error {}

const tableRef = (db, location) => db.collection('blackjackTables').doc(location);
const gameRef = (db, email) => db.collection('blackjackGames').doc(email);

// ==================== CARDS ====================
function handTotal(cards) {
  let total = 0;
  let aces = 0;
  for (const card of cards) {
    const rank = card.slice(0, -1);
    if (rank === 'A') { aces++; total += 11; }
    else total += Number(rank) || 10; // J, Q, K
  }
  while (total > 21 && aces > 0) { total -= 10; aces--; }
  return total;
}

const isBlackjack = cards => cards.length === 2 && handTotal(cards) === 21;

// A random card that isn't on the table yet.
function drawCard(game) {
  const left = DECK.filter(c => !game.player.includes(c) && !game.dealer.includes(c));
  return left[crypto.randomInt(left.length)];
}

// The dealer plays, then the hands are compared. Returns { outcome, reason }.
function playDealer(game) {
  game.dealer.push(drawCard(game));
  const playerBlackjack = isBlackjack(game.player);
  if (!playerBlackjack) {
    while (handTotal(game.dealer) < DEALER_STANDS_AT) game.dealer.push(drawCard(game));
  }
  const dealerBlackjack = isBlackjack(game.dealer);
  if (playerBlackjack && !dealerBlackjack) return { outcome: 'win', reason: 'blackjack' };
  if (dealerBlackjack && !playerBlackjack) return { outcome: 'lose', reason: 'dealer-blackjack' };

  const player = handTotal(game.player);
  const dealer = handTotal(game.dealer);
  if (dealer > 21) return { outcome: 'win', reason: 'dealer-bust' };
  if (player === dealer) return { outcome: 'push', reason: 'tie' };
  return player > dealer ? { outcome: 'win', reason: 'higher' } : { outcome: 'lose', reason: 'lower' };
}

// What the app gets. result: null while the game is still going.
function gameView(game, result = null) {
  return {
    id: game.id,
    location: game.location,
    bet: game.bet,
    player: game.player,
    dealer: game.dealer,
    playerTotal: handTotal(game.player),
    dealerTotal: handTotal(game.dealer),
    ...(result || {}), // outcome, reason, payout, becameOwner
  };
}

// ==================== MONEY ====================
// Ends the game: changes p and table (in memory) and returns the result.
// present: false if the player died since betting; the table then keeps the bet.
function settle(game, { outcome, reason }, p, table, email, present) {
  const sameOwner = !!table?.ownerEmail && table.claimedAt === game.tableClaimedAt;
  const payout = !present || outcome === 'lose' ? 0 : outcome === 'win' ? game.bet * 2 : game.bet;
  const toTable = game.bet * 2 - payout;
  let becameOwner = false;

  if (present) p.balance = (p.balance || 0) + payout;
  // Biggest single bet won, for the Big Player achievement
  if (present && outcome === 'win') p.biggestBlackjackWin = Math.max(p.biggestBlackjackWin || 0, game.bet);

  // If the owner died since the bet, the table no longer has anything to do with this game.
  if (sameOwner) {
    table.reserved = Math.max(0, (table.reserved || 0) - game.bet);
    table.balance = (table.balance || 0) + toTable;
    if (present && outcome === 'win' && table.balance + table.reserved === 0) {
      becameOwner = true;
      table.ownerEmail = email;
      table.ownerName = p.displayName;
      table.claimedAt = Date.now();
      table.maxBet = null; // the old owner's limit
    }
  }
  return { outcome, reason, payout, becameOwner };
}

// The player fields a game can change.
const changedStats = p => ({ balance: p.balance, biggestBlackjackWin: p.biggestBlackjackWin || 0 });

const PAYOUT_LABEL = { win: 'Blackjack Win', push: 'Blackjack Tie, Bet Returned' };

// Writes a payout to the player's history and returns it for the app.
async function logMoney(t, playerRef, p, amount, description) {
  await logTransaction({}, amount, description, { ...p, balance: (p.balance || 0) - amount }, playerRef, t);
  return { amount, description, balanceAfter: Math.round(p.balance), timestamp: Date.now() };
}

// ==================== ACTIONS (each one transaction) ====================
async function startGame(db, email, { location, amount } = {}, locations) {
  if (!locations.includes(location)) throw new BlackjackError('There is no blackjack table here.');
  if (!Number.isSafeInteger(amount) || amount < 1) throw new BlackjackError('Enter a whole dollar amount of at least $1.');
  const playerRef = db.collection('players').doc(email);

  return db.runTransaction(async (t) => {
    const p = (await t.get(playerRef)).data();
    const table = (await t.get(tableRef(db, location))).data();
    const running = await t.get(gameRef(db, email));

    if (!p || p.dead || !p.displayName) throw new BlackjackError('You cannot play right now.');
    if (running.exists) throw new BlackjackError('Finish the game you are playing first.');
    if (p.location !== location) throw new BlackjackError(`You are no longer in ${location}.`);
    if (!table?.ownerEmail) throw new BlackjackError('This table has no owner to play against.');
    if (table.ownerEmail === email) throw new BlackjackError('You cannot play at your own table.');
    if (table.maxBet && amount > table.maxBet) {
      throw new BlackjackError(`The highest bet allowed at this table is $${table.maxBet.toLocaleString('en-US')}.`);
    }
    if (amount > (table.balance || 0)) throw new BlackjackError("The table doesn't have enough money for that bet.");
    if (amount > getAvailableBalance(p)) throw new BlackjackError("You don't have that much money available.");

    const game = {
      id: crypto.randomUUID(),
      location,
      tableClaimedAt: table.claimedAt,
      displayName: p.displayName,
      bet: amount,
      player: [],
      dealer: [],
      expiresAt: Date.now() + TURN_MS,
    };
    game.player.push(drawCard(game));
    game.dealer.push(drawCard(game));
    game.player.push(drawCard(game));

    p.balance = (p.balance || 0) - amount;
    table.balance -= amount;
    table.reserved = (table.reserved || 0) + amount;
    const entries = [await logMoney(t, playerRef, p, -amount, `Blackjack Bet (${location})`)];

    let result = null;
    if (isBlackjack(game.player)) {
      result = settle(game, playDealer(game), p, table, email, true);
      if (result.payout > 0) {
        entries.push(await logMoney(t, playerRef, p, result.payout, `${PAYOUT_LABEL[result.outcome]} (${location})`));
      }
    } else {
      t.set(gameRef(db, email), game);
    }
    t.update(playerRef, changedStats(p));
    t.set(tableRef(db, location), table);
    return { game, result, player: p, entries };
  });
}

// move: { gameId, action: 'hit' | 'stand', cards }, where cards is how many cards the
// player had when choosing, so a double tap can't draw twice. null = time ran out.
// Returns null if there is no such game (any more).
async function continueGame(db, email, move) {
  if (move && move.action !== 'hit' && move.action !== 'stand') throw new BlackjackError('Invalid request.');
  const playerRef = db.collection('players').doc(email);

  return db.runTransaction(async (t) => {
    const game = (await t.get(gameRef(db, email))).data();
    if (!game) return null;
    const late = Date.now() >= game.expiresAt;
    if (!move && !late) return { game, result: null };
    if (move && (move.gameId !== game.id || move.cards !== game.player.length)) return { game, result: null };

    const p = (await t.get(playerRef)).data();
    const table = (await t.get(tableRef(db, game.location))).data();
    const present = !!p && !p.dead && p.displayName === game.displayName;

    let ending = null;
    if (!present) {
      ending = { outcome: 'lose', reason: 'left' };
    } else if (move?.action === 'hit' && !late) {
      game.player.push(drawCard(game));
      const total = handTotal(game.player);
      if (total > 21) ending = { outcome: 'lose', reason: 'bust' };
      else if (total === 21) ending = playDealer(game);
    } else {
      ending = playDealer(game);
    }

    if (!ending) {
      game.expiresAt = Date.now() + TURN_MS;
      t.set(gameRef(db, email), game);
      return { game, result: null };
    }

    const result = settle(game, ending, p, table, email, present);
    const entries = [];
    if (result.payout > 0) {
      entries.push(await logMoney(t, playerRef, p, result.payout, `${PAYOUT_LABEL[result.outcome]} (${game.location})`));
      t.update(playerRef, changedStats(p));
    }
    if (table) t.set(tableRef(db, game.location), table);
    t.delete(gameRef(db, email));
    return { game, result, player: present ? p : null, entries };
  });
}

// ==================== TIME LIMIT ====================
const timers = new Map(); // email -> timeout

function clearTimer(email) {
  clearTimeout(timers.get(email));
  timers.delete(email);
}

function scheduleTimeout(io, db, email, delay) {
  clearTimer(email);
  timers.set(email, setTimeout(async () => {
    timers.delete(email);
    try {
      report(io, db, email, await continueGame(db, email, null));
    } catch (err) {
      console.error('[BLACKJACK] Ending a timed out game failed, retrying soon:', err);
      scheduleTimeout(io, db, email, RETRY_MS);
    }
  }, Math.max(0, delay)));
}

// Tells a few random online players, never the winner, that someone won big.
function announceBigWin(io, winnerEmail, game, result) {
  if (result?.outcome !== 'win' || game.bet < BIG_WIN_MIN_BET) return;
  if (Math.random() >= BIG_WIN_CHANCE) return;

  const others = new Map(); // email -> sockets
  for (const s of io.sockets.sockets.values()) {
    const { email, displayName } = s.data || {};
    if (!email || !displayName || email === winnerEmail) continue;
    others.set(email, [...(others.get(email) || []), s]);
  }

  const waiting = [...others.values()];
  let left = 1 + Math.floor(Math.random() * BIG_WIN_MAX_PLAYERS);
  while (left-- > 0 && waiting.length > 0) {
    const [sockets] = waiting.splice(Math.floor(Math.random() * waiting.length), 1);
    for (const s of sockets) s.emit('blackjack-big-win', { message: BIG_WIN_MESSAGE });
  }
}

// Sends what happened to the player and keeps the timer in step with the game.
function report(io, db, email, played) {
  if (!played) return clearTimer(email);
  const { game, result, player, entries = [] } = played;

  if (result) clearTimer(email);
  else scheduleTimeout(io, db, email, game.expiresAt - Date.now());

  for (const s of io.sockets.sockets.values()) {
    if (s.data?.email !== email) continue;
    if (player) s.emit('update-stats', prepareForClient(player));
    for (const entry of entries) s.emit('new-transaction', entry);
    s.emit('blackjack-game', gameView(game, result));
  }
  announceBigWin(io, email, game, result);
  // The table's money (and perhaps its owner) changed
  if (entries.length > 0 || result) io.emit('blackjack-table-changed', { location: game.location });
}

// Call once when the server starts: picks up games left behind by a restart.
async function startBlackjackGames(db, io) {
  const games = await db.collection('blackjackGames').get();
  for (const doc of games.docs) scheduleTimeout(io, db, doc.id, doc.data().expiresAt - Date.now());
}

module.exports = {
  BlackjackError, tableRef, gameRef, handTotal, gameView,
  startGame, continueGame, report, startBlackjackGames,
};
