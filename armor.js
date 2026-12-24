const admin = require('firebase-admin');
const { logTransaction, getAvailableBalance, cleanupExpiredCrimeFreeze, prepareForClient, hasAdvancedBookkeeping } = require('./utils');
const { MAX_ARMOR_HEALTH } = require('./armor_health');

const armorTemplates = [
  // Footwear
  { name: 'Generic Aramid Boots', cost: 150, defense: 2, description: 'Basic protective footwear made from aramid fibers, offering moderate abrasion resistance and flame retardancy for entry-level tactical use. They provide essential foot protection against cuts, scrapes, and minor impacts but lack advanced durability for prolonged heavy-duty operations.', type: 'footwear' },
  { name: 'Kevlar Assault boots', cost: 310, defense: 4, description: 'Mid-range combat boots reinforced with Kevlar for improved puncture resistance and strength, suitable for mine-infested areas or assault operations. They offer better protection than basic aramids, with flame resistance and enhanced durability for military personnel.', type: 'footwear' },
  { name: 'Barmont T8 Velocity', cost: 640, defense: 8, description: 'Reliable multi-terrain tactical boots with a suede leather and nylon upper for breathability, comfort, and stability. Designed for heavy loads and demanding field conditions, they feature EVA midsoles for cushioning and Vibram outsoles for superior grip on varied surfaces.', type: 'footwear' },
  { name: 'Apex Recon', cost: 1000, defense: 9, description: 'Engineered for rapid, silent deployment, Apex Recon boots combine an ultra-lightweight, shock-absorbing sole with matte-black acoustic dampening materials—allowing operatives to sprint across rugged terrain without making a sound.', type: 'footwear' },
  { name: 'Powa Zephyt GTX', cost: 1520, defense: 13, description: 'High-performance, lightweight mission boots engineered for agility and weather protection. They offer a "second-skin" fit that provides maximum lateral stability without the bulk of traditional combat boots. They are the premier choice for special operations requiring high-speed movement across wet or unpredictable environments.', type: 'footwear' },
  { name: 'Solomon Mission 4D', cost: 1700, defense: 15, description: 'The pinnacle of military footwear with advanced 4D chassis for stability, GORE-TEX waterproofing, and Contagrip outsoles for exceptional grip. Ideal for rugged environments, they provide superior comfort, flexibility, and protection in wet or amphibious conditions, reducing fatigue during extended missions.', type: 'footwear' },

  // Body Armor
  { name: 'Flak Jacket', cost: 120, defense: 2, description: 'Entry-level protective vest designed primarily to shield against shrapnel and fragments from explosions, using layered nylon or ballistic nylon. It offers limited ballistic resistance and is not intended for direct bullet impacts, making it suitable for basic fragmentation defense.', type: 'armor' },
  { name: 'Generic Aramid Armor', cost: 300, defense: 4, description: 'Fundamental heat-resistant body armor made from aramid fibers, providing moderate strength and protection against cuts, abrasions, and flames. It serves as a lightweight alternative to heavier materials but offers limited ballistic resistance compared to specialized variants.', type: 'armor' },
  { name: 'Full Kevlar Armor', cost: 750, defense: 6, description: 'Sturdy ballistic-resistant vest using multiple layers of Kevlar fabric, offering high tensile strength (up to five times that of steel by weight) and protection against bullets and fragments. It absorbs impact energy effectively but may require additional plates for higher threats.', type: 'armor' },
  { name: 'SAPI Armor', cost: 2200, defense: 8, description: 'Ceramic composite plates inserted into vests for enhanced small arms protection, capable of stopping up to 7.62mm rounds. They provide multi-hit capability when backed by soft armor, focusing on vital organ defense with a balance of weight and durability.', type: 'armor' },
  { name: 'ESAPI Armor', cost: 5000, defense: 12, description: 'Upgraded ceramic plates offering superior defense against armor-piercing rounds (e.g., .30-06 AP), meeting NIJ Level IV standards. Lighter than traditional materials, they provide multi-hit resistance for high-threat environments, ideal for military operations.', type: 'armor' },
  { name: 'XSAPI Armor', cost: 12000, defense: 15, description: 'Experimental advanced plates with added layers like Spectra for superior tungsten-core AP protection, capable of withstanding multiple high-velocity hits. Designed for extreme threats, they incorporate silicon-enhanced boron carbide for maximum strength and reduced weight.', type: 'armor' },
  { name: 'Hybrid Plate RF-3 Armor', cost: 0, defense: 20, description: 'Cutting-edge composite plates combining silicon carbide, polyethylene, and advanced ceramics for RF3/Level IV protection against extreme ballistic threats. Lightweight with full edge-to-edge coverage, they offer unmatched multi-hit resistance and environmental durability.', type: 'armor' },

  // Headwear
  { name: 'Ballistic goggles', cost: 170, defense: 4, description: 'Basic protective eyewear designed to shield against fragments, shrapnel, and small projectiles. They meet military standards for impact resistance and integrate with helmets for essential eye safety in combat environments.', type: 'headwear' },
  { name: 'Tactical Mask', cost: 430, defense: 8, description: 'Mid-level headgear providing ballistic protection against fragments and low-velocity impacts, with features like anti-fog lenses and modular accessories. It offers full coverage for improved defense in military and law enforcement operations.', type: 'headwear' },
  { name: 'GTEK FLEX Ballistic Helmet', cost: 1150, defense: 12, description: 'A versatile combat helmet that balances weight with reliable protection. The FLEX is designed to stop handgun rounds and shrapnel while providing "flex" mounting points for night vision goggles (NVG) and communication headsets. It represents a significant step up in survivability for frontline infantry.', type: 'headwear' },
  { name: 'Ops-Core RF1 Helmet', cost: 1600, defense: 15, description: 'Advanced high-cut ballistic helmet with hybrid composite shell for protection against 7.62mm rifle rounds and fragments. Lightweight (around 3.5 lbs) with EPP liner for comfort, it\'s designed for extreme conditions and accessory integration.', type: 'headwear' },
];

// ==================== STORE INVENTORY ====================
// Gear listed here stays in armorTemplates (so it keeps working when a player
// has it) but is never shown in, or sold by, the store.
const NOT_SOLD_IN_STORE = new Set([
  'Powa Zephyt GTX',
  'Solomon Mission 4D',
  'Ops-Core RF1 Helmet',
]);
const storeArmor = armorTemplates.filter(a => !NOT_SOLD_IN_STORE.has(a.name));

function handleRequestArmor(socket) {
  socket.emit('armor-list', storeArmor);
}

async function handlePurchaseArmor(db, socket, data) {
  const email = socket.data.email;
  if (!email || !Array.isArray(data?.items) || typeof data.totalCost !== 'number' || data.totalCost < 0) {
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

      // Validate every item against server master list
      let calculatedCost = 0;
      const validatedItems = [];

      for (const item of data.items) {
        // Only gear the store actually sells can be bought.
        const template = storeArmor.find(a => a.name === item.name);
        if (!template ||
            template.cost !== item.cost ||
            template.defense !== item.defense ||
            template.type !== item.type) {
          throw new Error('INVALID_ARMOR_DATA');
        }
        calculatedCost += template.cost;
        validatedItems.push({
          ...template,
          value: template.cost || 0,
          armorHealth: MAX_ARMOR_HEALTH,
        });
      }

      if (calculatedCost !== data.totalCost) throw new Error('COST_MISMATCH');

      // Apply changes
      p.inventory = Array.isArray(p.inventory) ? p.inventory.concat(validatedItems) : validatedItems;
      p.balance -= data.totalCost;

      transaction.set(docRef, p);

      // Write transaction history inside the same transaction
      const historyRef = docRef.collection('transactions').doc();
      transaction.set(historyRef, {
        amount: -data.totalCost,
        description: 'Armor Purchased',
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
      description: 'Armor Purchased',
      balanceAfter: updatedPlayer.balance,
    };
    if (hasAdvancedBookkeeping(updatedPlayer)) {
      txPayload.timestamp = Date.now();
    }
    socket.emit('new-transaction', txPayload);

    socket.emit('purchase-result', { success: true, message: 'Armor purchased!' });

  } catch (err) {
    if (err.message === 'INSUFFICIENT_FUNDS') {
      socket.emit('purchase-result', { success: false, message: 'Not enough money (some funds may be temporarily frozen)' });
    } else if (err.message === 'COST_MISMATCH' || err.message === 'INVALID_ARMOR_DATA') {
      console.warn(`[ARMOR] Invalid purchase attempt by ${email}`);
      socket.emit('purchase-result', { success: false, message: 'Invalid armor data' });
    } else if (err.message === 'PLAYER_NOT_FOUND') {
      // silent
    } else {
      console.error('[ARMOR] Transaction failed:', err);
      socket.emit('purchase-result', { success: false, message: 'Purchase failed. Please try again.' });
    }
  }
}

module.exports = {
  armorTemplates,
  storeArmor,
  handleRequestArmor,
  handlePurchaseArmor,
};