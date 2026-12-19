const admin = require('firebase-admin');
const { logTransaction, getAvailableBalance, cleanupExpiredCrimeFreeze, prepareForClient, hasAdvancedBookkeeping } = require('./utils');

// ==================== WEAPON MASTER LIST (SERVER-AUTHORITATIVE) ====================
const weaponTemplates = [
  { name: 'Small Knife', description: 'A compact blade for quick stabs and slashes in close-quarters combat.', power: 10, cost: 30, type: 'weapon' },
  { name: 'Baseball Bat', description: 'A sturdy wooden club ideal for blunt force trauma in melee situations.', power: 18, cost: 120, type: 'weapon' },
  { name: 'Machete', description: 'A large chopping blade effective for hacking through obstacles or enemies.', power: 25, cost: 250, type: 'weapon' },
  { name: 'Splitting Maul', description: 'A heavy hammer-axe hybrid designed for powerful overhead strikes.', power: 30, cost: 350, type: 'weapon' },
  { name: 'Ruger Mark IV', description: 'A reliable .22 caliber pistol perfect for target practice and small game.', power: 70, cost: 520, type: 'weapon' },
  { name: 'Glock 45 Gen 5', description: 'A versatile 9mm handgun known for its durability and high-capacity magazine.', power: 150, cost: 700, type: 'weapon' },
  { name: 'Remington R1 Enhanced', description: 'A 1911-style .45 pistol with improved ergonomics and accuracy.', power: 190, cost: 780, type: 'weapon' },
  { name: 'Walther PDP Pro', description: 'A premium 9mm striker-fired pistol optimized for tactical use with modular ergonomics, crisp trigger, and full optics-ready capability.', power: 210, cost: 850, type: 'weapon' },
  { name: 'Mossberg 590 Shotgun', description: 'A pump-action 12-gauge shotgun excellent for close-range crowd control.', power: 260, cost: 1200, type: 'weapon' },
  { name: 'MP5 SMG', description: 'A compact 9mm submachine gun favored for its controllability in full-auto fire.', power: 330, cost: 4000, type: 'weapon' },
  { name: 'H&K UMP5', description: 'A .45 caliber submachine gun offering superior stopping power in CQB.', power: 380, cost: 4600, type: 'weapon' },
  { name: 'SLR104 AK-74', description: 'A modernized 5.45mm assault rifle with reliable performance in various conditions.', power: 405, cost: 6200, type: 'weapon' },
  { name: 'CZ Bren 2', description: 'A modern Czech 5.56mm assault rifle renowned for its exceptional reliability, lightweight modular design, and superior ergonomics.', power: 430, cost: 7500, type: 'weapon' },
  { name: 'M4 Carbine', description: 'A lightweight 5.56mm carbine widely used for its modularity and accuracy.', power: 480, cost: 8400, type: 'weapon' },
  { name: 'SCAR-16 Mk II', description: 'A battle-proven 5.56mm assault rifle with quick barrel swap capabilities.', power: 515, cost: 10500, type: 'weapon' },
  { name: 'M16A4', description: 'A full-length 5.56mm rifle known for its precision in semi-automatic fire.', power: 540, cost: 16400, type: 'weapon' },
  { name: 'XM7', description: 'A next-generation 6.8x51mm battle rifle adopted by the U.S. Army for superior range, penetration, and lethality compared to legacy 5.56mm platforms.', power: 560, cost: 17200, type: 'weapon' },
  { name: 'Remington SPC', description: 'A hard-hitting cartridge that offers a step up in stopping power toward the XM7 while retaining the lightweight mobility of the M16A4.', power: 585, cost: 18000, type: 'weapon' },
  { name: 'M24 Sniper', description: 'A bolt-action 7.62mm rifle designed for long-range precision shots.', power: 620, cost: 22000, type: 'weapon' },
  { name: 'Barrett M82', description: 'A .50 caliber anti-materiel rifle capable of penetrating light armor at distance.', power: 650, cost: 28000, type: 'weapon' },
];

// ==================== STORE INVENTORY ====================
// The store sells nothing stronger than the AK-74. Stronger weapons can only be
// stolen in operations (they stay in weaponTemplates for that).
const STORE_MAX_POWER = weaponTemplates.find(w => w.name === 'SLR104 AK-74').power;
const storeWeapons = weaponTemplates.filter(w => w.power <= STORE_MAX_POWER);

// ==================== REQUEST WEAPONS LIST ====================
function handleRequestWeapons(socket) {
  socket.emit('weapons-list', storeWeapons);
}

// ==================== PURCHASE WEAPONS (TRANSACTIONAL + SERVER VALIDATION) ====================
async function handlePurchaseWeapons(db, socket, data) {
  const email = socket.data.email;
  if (!email || !Array.isArray(data.items) || typeof data.totalCost !== 'number' || data.totalCost < 0) {
    socket.emit('purchase-result', { success: false, message: 'Invalid request' });
    return;
  }

  const docRef = db.collection('players').doc(email);

  try {
    const updatedPlayer = await db.runTransaction(async (transaction) => {
      const doc = await transaction.get(docRef);
      if (!doc.exists) throw new Error('PLAYER_NOT_FOUND');

      const p = doc.data();
      cleanupExpiredCrimeFreeze(p);

      const availableBalance = getAvailableBalance(p);
      if (availableBalance < data.totalCost) throw new Error('INSUFFICIENT_FUNDS');

      // Validate every weapon against the store list (blocks buying stronger weapons)
      let calculatedCost = 0;
      const validatedItems = [];

      for (const item of data.items) {
        const template = storeWeapons.find(w => w.name === item.name);
        if (!template ||
            template.cost !== item.cost ||
            template.power !== item.power ||
            template.type !== item.type) {
          throw new Error('INVALID_WEAPON_DATA');
        }
        calculatedCost += template.cost;
        validatedItems.push({
          ...template,
          value: template.cost || 0,
        });
      }

      if (calculatedCost !== data.totalCost) throw new Error('COST_MISMATCH');

      // Apply changes
      p.inventory = Array.isArray(p.inventory)
        ? p.inventory.concat(validatedItems)
        : validatedItems;
      p.balance -= data.totalCost;

      transaction.set(docRef, p);

      // Write transaction history inside the same transaction
      const historyRef = docRef.collection('transactions').doc();
      transaction.set(historyRef, {
        amount: -data.totalCost,
        description: 'Weapons Purchased',
        timestamp: admin.firestore.FieldValue.serverTimestamp(),
        balanceAfter: p.balance,
      });

      return p;
    });

    // Only emit after the transaction succeeds
    socket.emit('update-stats', prepareForClient(updatedPlayer));

    // Emit new-transaction so the client transaction history updates
    const txPayload = {
      amount: -data.totalCost,
      description: 'Weapons Purchased',
      balanceAfter: updatedPlayer.balance,
    };
    if (hasAdvancedBookkeeping(updatedPlayer)) {
      txPayload.timestamp = Date.now();
    }
    socket.emit('new-transaction', txPayload);

    socket.emit('purchase-result', { success: true, message: 'Weapons purchased!' });

  } catch (err) {
    if (err.message === 'INSUFFICIENT_FUNDS') {
      socket.emit('purchase-result', {
        success: false,
        message: 'Not enough money (some funds may be temporarily frozen)',
      });
    } else if (err.message === 'COST_MISMATCH' || err.message === 'INVALID_WEAPON_DATA') {
      console.warn(`[WEAPONS] Invalid purchase attempt by ${email}`);
      socket.emit('purchase-result', { success: false, message: 'Invalid weapon data' });
    } else if (err.message === 'PLAYER_NOT_FOUND') {
      // silent
    } else {
      console.error('[WEAPONS] Transaction failed:', err);
      socket.emit('purchase-result', { success: false, message: 'Purchase failed. Please try again.' });
    }
  }
}

module.exports = {
  weaponTemplates,
  handleRequestWeapons,
  handlePurchaseWeapons,
};