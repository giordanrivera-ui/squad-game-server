const { logTransaction, getAvailableBalance, cleanupExpiredCrimeFreeze, prepareForClient, hasAdvancedBookkeeping } = require('./utils');

// ==================== LOCATIONS ====================
const normalLocations = [
  "Riverstone", "Thornbury", "Vostokgrad", "Eichenwald", "Montclair",
  "Valleora", "Lónghǎi", "Sakuragawa", "Cawayan Heights"
];

// ==================== TRAVEL COSTS ====================
const travelCosts = {
  "Riverstone": 115,
  "Thornbury": 140,
  "Vostokgrad": 110,
  "Eichenwald": 120,
  "Montclair": 100,
  "Valleora": 160,
  "Lónghǎi": 140,
  "Sakuragawa": 190,
  "Cawayan Heights": 55
};

// ==================== PENDING TRAVEL AUTHORIZATIONS ====================
// Short-lived in-memory authorizations. No Firestore writes.
// A hacked client cannot complete travel without a valid pending entry
// that the server itself created.
const pendingTravel = new Map(); // email -> { destination, cost, expiresAt }
const TRAVEL_AD_WINDOW_MS = 3 * 60 * 1000; // 3 minutes to finish the ad

// ==================== RATE LIMITING ====================
const travelCooldowns = new Map(); // email -> lastInitiateAt
const TRAVEL_INITIATE_COOLDOWN_MS = 5 * 1000; // 5 seconds between initiate attempts

// Periodic cleanup of expired authorizations and old cooldowns
setInterval(() => {
  const now = Date.now();
  for (const [email, pending] of pendingTravel) {
    if (pending.expiresAt < now) pendingTravel.delete(email);
  }
  for (const [email, ts] of travelCooldowns) {
    if (now - ts > TRAVEL_INITIATE_COOLDOWN_MS * 2) travelCooldowns.delete(email);
  }
}, 60 * 1000);

// ==================== INITIATE TRAVEL (creates ad authorization) ====================
async function handleInitiateTravel(db, socket, destination) {
  const email = socket.data.email;
  if (!email || typeof destination !== 'string') return;

  // Rate limit initiate attempts
  const last = travelCooldowns.get(email) || 0;
  if (Date.now() - last < TRAVEL_INITIATE_COOLDOWN_MS) {
    socket.emit('travel-result', {
      success: false,
      message: 'Please wait a few seconds before trying to travel again.'
    });
    return;
  }
  travelCooldowns.set(email, Date.now());

  const docRef = db.collection('players').doc(email);
  const doc = await docRef.get();
  if (!doc.exists) return;

  const player = doc.data();
  cleanupExpiredCrimeFreeze(player);

  if (player.location === destination || travelCosts[destination] === undefined) {
    socket.emit('travel-result', { success: false, message: 'Invalid destination.' });
    return;
  }

  // Prison check
  if (player.prisonEndTime && player.prisonEndTime > Date.now()) {
    socket.emit('travel-result', { success: false, message: 'You cannot travel while in prison.' });
    return;
  }

  const cost = travelCosts[destination];
  const available = getAvailableBalance(player);
  if (available < cost) {
    socket.emit('travel-result', { success: false, message: 'Not enough money.' });
    return;
  }

  // Create one-time authorization
  pendingTravel.set(email, {
    destination,
    cost,
    expiresAt: Date.now() + TRAVEL_AD_WINDOW_MS
  });

  socket.emit('travel-ad-required', { destination, cost });
}

// ==================== CONFIRM TRAVEL (only after ad completed) ====================
async function handleConfirmTravel(db, socket) {
  const email = socket.data.email;
  if (!email) return;

  const pending = pendingTravel.get(email);
  if (!pending || pending.expiresAt < Date.now()) {
    pendingTravel.delete(email);
    socket.emit('travel-result', {
      success: false,
      message: 'Travel authorization expired or missing. Please try again.'
    });
    return;
  }

  // One-time use
  pendingTravel.delete(email);

  // Perform the actual transactional travel
  await handleTravel(db, socket, pending.destination);
}

// ==================== ACTUAL TRAVEL (transactional, only called after ad) ====================
async function handleTravel(db, socket, destination) {
  const email = socket.data.email;
  if (!email || typeof destination !== 'string') return;

  const docRef = db.collection('players').doc(email);

  let result;
  try {
    result = await db.runTransaction(async (tx) => {
      const snap = await tx.get(docRef);
      if (!snap.exists) return null;

      const player = snap.data();

      // They may have been caught while watching the ad
      if (player.prisonEndTime && player.prisonEndTime > Date.now()) {
        return { skip: true, message: 'You cannot travel while in prison.' };
      }

      // Clean expired freeze on the in-memory object
      cleanupExpiredCrimeFreeze(player);

      if (player.location === destination || travelCosts[destination] === undefined) {
        return { skip: true };
      }

      const cost = travelCosts[destination];
      const available = getAvailableBalance(player);
      if (available < cost) {
        return { skip: true, reason: 'insufficient' };
      }

      const newBalance = (player.balance || 0) - cost;

      // Arrivals per location, for the Traveller achievement
      const visits = player.locationVisits || {};

      // Only update the fields that must change
      tx.update(docRef, {
        balance: newBalance,
        location: destination,
        locationVisits: { ...visits, [destination]: (visits[destination] || 0) + 1 }
      });

      // Write the transaction record atomically with the balance change
      await logTransaction(
        socket,
        -cost,
        `Travel to ${destination}`,
        player, // still has the balance from before the trip
        docRef,
        tx
      );

      return {
        newBalance,
        destination,
        cost,
        displayName: player.displayName
      };
    });
  } catch (err) {
    console.error('[TRAVEL] transaction failed:', err.message || err);
    socket.emit('travel-result', { success: false, message: 'Travel failed. Please try again.' });
    return;
  }

  if (!result || result.skip) {
    socket.emit('travel-result', { success: false, message: result?.message || 'Travel could not be completed.' });
    return;
  }

  // Transaction committed — now safe to emit
  const freshSnap = await docRef.get();
  const updatedPlayer = freshSnap.exists ? freshSnap.data() : {};

  const txPayload = {
    amount: -result.cost,
    description: `Travel to ${result.destination}`,
    balanceAfter: result.newBalance
  };
  if (hasAdvancedBookkeeping(updatedPlayer)) {
    txPayload.timestamp = Date.now();
  }
  socket.emit('new-transaction', txPayload);

  socket.emit('update-stats', prepareForClient({
    ...updatedPlayer,
    balance: result.newBalance,
    location: result.destination
  }));

  socket.emit('travel-result', {
    success: true,
    message: `Traveled to ${result.destination}.`
  });
}

module.exports = {
  normalLocations,
  travelCosts,
  handleTravel,          // kept for any internal callers
  handleInitiateTravel,
  handleConfirmTravel
};
