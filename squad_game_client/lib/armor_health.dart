/// Armor Health, shown on headwear, body armor and footwear. The server decides
/// everything: keep these two numbers in step with armor_health.js.
const int maxArmorHealth = 50;

/// Skill needed to repair armor from the inventory.
const int armorRepairSkill = 9;

/// From this much Skill, the profile's Skill bar shows where repairing unlocks.
const int armorRepairHintFromSkill = 6;

bool isArmorItem(Map item) => const {'headwear', 'armor', 'footwear'}.contains(item['type']);

/// Armor from before Armor Health existed has no number saved: it counts as full.
int armorHealthOf(Map item) => (item['armorHealth'] as num?)?.toInt() ?? maxArmorHealth;

/// What [item] is worth with its wear: armor loses value in proportion to its
/// missing Armor Health. The same sum as priceWithWear in armor_health.js.
int armorValue(Map item, int fullPrice) =>
    isArmorItem(item) ? fullPrice * armorHealthOf(item) ~/ maxArmorHealth : fullPrice;

String armorHealthText(Map item) => 'Armor Health ${armorHealthOf(item)}/$maxArmorHealth';
