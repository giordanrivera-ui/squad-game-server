const admin = require('firebase-admin');
const { getAvailableBalance, cleanupExpiredCrimeFreeze, hasAdvancedBookkeeping, prepareForClient } = require('./utils');

// ==================== VEHICLE MASTER LIST (SERVER-AUTHORITATIVE) ====================
const vehicleTemplates = [
  { name: 'Bicycle', power: 50, cost: 350, skillReq: 0, description: 'A human-powered vehicle with two wheels, propelled by pedaling.', defense: 0, health: 100},
  { name: 'Motorcycle', power: 75, cost: 4200, skillReq: 0, description: 'A two-wheeled powered vehicle with a seat or saddle, designed for rider and passenger.', defense: 1, health: 100},
  { name: 'Corolla', power: 150, cost: 18000, skillReq: 0, description: 'A compact sedan known for reliability, fuel efficiency, and affordability.', defense: 2, health: 100},
  { name: 'Jeep', power: 200, cost: 36000, skillReq: 1, description: 'Rugged off-road SUV with removable doors/roof, excellent trail capability.', defense: 3, health: 100},
  { name: 'Strada Pickup Truck', power: 280, cost: 55000, skillReq: 1, description: 'Mid-size pickup with rugged design, diesel engine, good for work/adventure.', defense: 3, health: 100},
  { name: 'Hummer H1', power: 360, cost: 80000, skillReq: 2, description: 'Civilian version of military Humvee, extreme off-road 4x4 with high ground clearance.', defense: 4, health: 100},
  { name: 'M998 Humvee', power: 500, cost: 92000, skillReq: 4, description: 'Military 4x4 utility vehicle, highly mobile, multi-purpose.', defense: 4, health: 100},
  { name: 'M-ATV', power: 750, cost: 475000, skillReq: 5, description: 'Mine-resistant ambush-protected all-terrain vehicle for troop protection in hazardous environments.', defense: 5, health: 100},
  { name: 'MaxxPro MRAP', power: 900, cost: 1400000, skillReq: 6, description: 'Armored fighting vehicle designed for IED protection, V-hull design.', defense: 5, health: 100},
  { name: 'AMPV', power: 1200, cost: 4500000, skillReq: 8, description: 'Armored multi-purpose vehicle replacing M113, for troop transport and support.', defense: 6, health: 100},
  { name: 'Stryker M1126', power: 1500, cost: 5250000, skillReq: 10, description: 'Wheeled armored personnel carrier, highly mobile 8x8 for infantry transport.', defense: 7, health: 100},
  { name: 'M1 Abrams', power: 2000, cost: 8200000, skillReq: 12, description: 'Third-generation main battle tank with advanced armor, 120mm gun, high mobility.', defense: 8, health: 100},
];

// ==================== REQUEST VEHICLES LIST ====================
function handleRequestVehicles(socket) {
  socket.emit('vehicles-list', vehicleTemplates);
}

// ==================== PURCHASE VEHICLES (SECURE SERVER VALIDATION) ====================
// The app only says which vehicles it wants. The price and the vehicle itself
// always come from vehicleTemplates, never from the app.
async function handlePurchaseVehicles(db, socket, data) {
  const email = socket.data.email;
  if (!email || !Array.isArray(data?.items) || data.items.length === 0) {
    socket.emit('purchase-result', { success: false, message: 'Invalid request' });
    return;
  }

  const vehicles = [];
  let totalCost = 0;
  for (const item of data.items) {
    const template = vehicleTemplates.find(v => v.name === item?.name);
    if (!template) {
      socket.emit('purchase-result', { success: false, message: 'Invalid vehicle data' });
      return;
    }
    totalCost += template.cost;
    vehicles.push({ ...template, health: 100, type: 'vehicle' });
  }

  // The player saw a different price than the server's: don't charge them.
  if (data.totalCost !== totalCost) {
    console.warn(`[VEHICLES] Purchase refused for ${email}: app total ${data.totalCost}, real total ${totalCost}`);
    socket.emit('purchase-result', { success: false, message: 'Invalid vehicle data' });
    return;
  }

  const docRef = db.collection('players').doc(email);

  try {
    const p = await db.runTransaction(async (transaction) => {
      const doc = await transaction.get(docRef);
      if (!doc.exists) throw new Error('PLAYER_NOT_FOUND');

      const player = doc.data();
      cleanupExpiredCrimeFreeze(player);
      if (getAvailableBalance(player) < totalCost) throw new Error('INSUFFICIENT_FUNDS');

      player.balance -= totalCost;
      player.inventory = (Array.isArray(player.inventory) ? player.inventory : []).concat(vehicles);
      transaction.set(docRef, player);

      transaction.set(docRef.collection('transactions').doc(), {
        amount: -totalCost,
        description: 'Vehicles Purchased',
        balanceAfter: Math.round(player.balance),
        timestamp: admin.firestore.FieldValue.serverTimestamp(),
      });
      return player;
    });

    socket.emit('update-stats', prepareForClient(p));
    const txPayload = {
      amount: -totalCost,
      description: 'Vehicles Purchased',
      balanceAfter: Math.round(p.balance),
    };
    if (hasAdvancedBookkeeping(p)) txPayload.timestamp = Date.now();
    socket.emit('new-transaction', txPayload);
    socket.emit('purchase-result', { success: true, message: 'Vehicles purchased!' });
  } catch (err) {
    if (err.message === 'INSUFFICIENT_FUNDS') {
      socket.emit('purchase-result', { success: false, message: 'Not enough money (some funds may be temporarily frozen)' });
    } else {
      console.error('[VEHICLES] Purchase failed:', err);
      socket.emit('purchase-result', { success: false, message: 'Purchase failed. Please try again.' });
    }
  }
}

module.exports = {
  vehicleTemplates,
  handleRequestVehicles,
  handlePurchaseVehicles
};
