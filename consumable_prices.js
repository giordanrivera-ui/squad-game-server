// consumable_prices.js
// ==================== SETTINGS (adjust these) ====================
// Full (100%) sale price by quality. Used for selling, for the value of newly stolen
// items, and by the app (sent in `init`), so this is the only copy.
const CONSUMABLE_PRICES = {
  'Epinephrine solution': { 1: 20, 2: 20, 3: 20, 4: 30, 5: 30 },
  'BPC-157': { 1: 20, 2: 20, 3: 20, 4: 30, 5: 30 },
};

// Price of one consumable, or 0 if it isn't in the list.
function consumablePrice(name, quality) {
  return CONSUMABLE_PRICES[name]?.[quality ?? 1] ?? 0;
}

module.exports = { CONSUMABLE_PRICES, consumablePrice };
