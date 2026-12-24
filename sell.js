const { prepareForClient } = require('./utils');
const { weaponTemplates } = require('./weapons');
const { armorTemplates } = require('./armor');
const { vehicleTemplates } = require('./vehicles');
const { consumablePrice } = require('./consumable_prices');
const { isArmor, getArmorHealth, priceWithWear } = require('./armor_health');

// ==================== SELLING ====================
// The server decides everything about a sale:
// - every item must actually be in the player's inventory (on the server),
// - each item's price comes from the server's own item lists, never from the app,
// - the payout is worked out here; the total the app shows is ignored.
// Epinephrine and BPC-157 are priced by quality in consumable_prices.js.
// Items not in any list sell for $0. Worn armor is worth less (armor_health.js).

const MAX_ITEMS_PER_SALE = 200;

// Rate → chance the sale goes through, and the ban if it doesn't.
// The app shows these to the player: if you change them, also update
// _sellOptions in squad_game_client/lib/inventory_page.dart.
const SELL_RATES = {
  60: { successChance: 1.0, banMs: 0 },
  80: { successChance: 0.45, banMs: 3 * 60 * 60 * 1000 },  // 3 hours
  100: { successChance: 0.12, banMs: 8 * 60 * 60 * 1000 }, // 8 hours
};

const PRICE_BY_NAME = new Map(
  [...weaponTemplates, ...armorTemplates, ...vehicleTemplates].map(t => [t.name, Math.max(0, Math.floor(t.cost || 0))])
);

// Base (100%) price of an item, from the server's item lists.
function basePrice(item) {
  return priceWithWear(item, PRICE_BY_NAME.get(item?.name) ?? consumablePrice(item?.name, item?.quality));
}

// Same item? Name and type must match; for items with a quality (consumables),
// the quality must match too, and for armor the Armor Health.
function sameItem(owned, requested) {
  if (!owned || !requested) return false;
  if (owned.name !== requested.name || owned.type !== requested.type) return false;
  if (owned.quality != null || requested.quality != null) return owned.quality === requested.quality;
  if (isArmor(owned)) return getArmorHealth(owned) === getArmorHealth(requested);
  return true;
}

class SellError extends Error {}

// Works out a sale against the player's real inventory.
// Returns { remaining, sold, payout } or throws SellError.
function planSale(inventory, requestedItems, rate, now = Date.now()) {
  const remaining = [...(inventory || [])];
  const sold = [];
  let payout = 0;
  for (const requested of requestedItems) {
    const index = remaining.findIndex(owned => sameItem(owned, requested));
    if (index === -1) throw new SellError('Some of those items are no longer in your inventory.');
    const owned = remaining[index];
    if (owned.frozenUntil && owned.frozenUntil > now) {
      throw new SellError('You cannot sell items stolen from a recent crime yet.');
    }
    payout += Math.floor(basePrice(owned) * (rate / 100));
    sold.push(owned);
    remaining.splice(index, 1);
  }
  return { remaining, sold, payout };
}

async function sellItems(db, socket, email, data, { logTransaction, random = Math.random } = {}) {
  const rate = data?.rate;
  const items = data?.items;
  if (!SELL_RATES[rate] || ![60, 80, 100].includes(rate)) throw new SellError('Invalid sell rate.');
  if (!Array.isArray(items) || items.length === 0) throw new SellError('No items selected.');
  if (items.length > MAX_ITEMS_PER_SALE) throw new SellError(`You can sell at most ${MAX_ITEMS_PER_SALE} items at once.`);

  const docRef = db.collection('players').doc(email);
  return db.runTransaction(async (t) => {
    const doc = await t.get(docRef);
    if (!doc.exists) throw new SellError('Your player profile was not found.');
    const p = doc.data();

    if (Date.now() < (p.sellBanEndTime || 0)) throw new SellError('You are still looking for new customers. Try again later.');

    // Check every item before rolling, so a bad request never causes a ban.
    const { remaining, payout } = planSale(p.inventory, items, rate);

    const { successChance, banMs } = SELL_RATES[rate];
    if (random() >= successChance && banMs > 0) {
      p.sellBanEndTime = Date.now() + banMs;
      p.sellBanDurationMs = banMs; // lets the dashboard ring show how much of the wait is left
      t.update(docRef, { sellBanEndTime: p.sellBanEndTime, sellBanDurationMs: banMs });
      return {
        success: false,
        noBuyer: true,
        message: `No buyers at that price! It will take ${banMs / (60 * 60 * 1000)} hours to find new customers.`,
        player: p,
      };
    }

    if (logTransaction) await logTransaction(socket, payout, 'Items Sold', p, docRef, t);
    p.inventory = remaining;
    p.balance = (p.balance || 0) + payout;
    t.update(docRef, { inventory: p.inventory, balance: p.balance });
    return {
      success: true,
      message: `Items sold for $${payout.toLocaleString('en-US')}!`,
      player: p,
      payout,
    };
  });
}

function registerSellHandlers(socket, { db, logTransaction }) {
  socket.on('sell-items', async (data) => {
    const email = socket.data.email;
    if (!email) return;
    try {
      const result = await sellItems(db, socket, email, data, { logTransaction });
      // noBuyer tells the app this was a lost gamble, not a refused sale.
      socket.emit('sell-result', { success: result.success, noBuyer: !!result.noBuyer, message: result.message });
      socket.emit('update-stats', prepareForClient(result.player));
      if (result.success) {
        socket.emit('new-transaction', {
          amount: result.payout,
          description: 'Items Sold',
          balanceAfter: Math.round(result.player.balance),
          timestamp: Date.now(),
        });
      }
    } catch (err) {
      if (!(err instanceof SellError)) console.error('[SELL] Sale failed:', err);
      socket.emit('sell-result', {
        success: false,
        message: err instanceof SellError ? err.message : 'Could not complete the sale. Please try again.',
      });
    }
  });
}

module.exports = { registerSellHandlers, sellItems, planSale, basePrice, SellError, SELL_RATES };
