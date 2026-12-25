const { PROPERTIES } = require('./properties/constants'); // adjust path if needed

function calculateNetWorth(player) {
  if (!player || typeof player !== 'object') return 0;

  const balance = typeof player.balance === 'number' ? player.balance : 0;

  // Inventory, and items in the bunker, at 60% of (value || cost)
  // Loaded here because armor_health.js itself needs utils.js, which loads this file
  const { priceWithWear } = require('./armor_health');
  let inventoryValue = 0;
  const inventory = [
    ...(Array.isArray(player.inventory) ? player.inventory : []),
    ...(player.bunker?.items || []),
  ];
  for (const item of inventory) {
    if (item && typeof item === 'object') {
      const val = (typeof item.value === 'number' ? item.value
                 : typeof item.cost === 'number' ? item.cost
                 : 0);
      inventoryValue += priceWithWear(item, val);
    }
  }
  const inventoryAt60 = Math.floor(inventoryValue * 0.6);

  let propertiesValue = 0;
  const owned = Array.isArray(player.ownedProperties) ? player.ownedProperties : [];
  for (const name of owned) {
    if (typeof name !== 'string') continue;
    const prop = PROPERTIES.find(p => p.name === name);
    if (prop && typeof prop.cost === 'number') {
      propertiesValue += prop.cost;
    }
  }

  return balance + (player.bunker?.balance || 0) + inventoryAt60 + propertiesValue;
}

module.exports = { calculateNetWorth };