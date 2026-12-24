const admin = require('firebase-admin');
const { prepareForClient, getAvailableBalance, hasAdvancedBookkeeping } = require('./utils');

// ==================== ARMOR HEALTH ====================
// Headwear, body armor and footwear start with this much Armor Health. Each
// piece the player is wearing loses 1 every time it helps against damage:
// - a successful regular op (being caught doesn't use armor),
// - a failed motorbike theft,
// - a special op,
// - surviving another player's kill attempt.
// At 0 the piece is unequipped and gone for good.
// The app has its own copy of these two numbers in
// squad_game_client/lib/armor_health.dart: change them there too.
const MAX_ARMOR_HEALTH = 50;
const ARMOR_REPAIR_SKILL = 9; // Skill needed to repair armor

const ARMOR_SLOTS = ['headwear', 'armor', 'footwear'];

const isArmor = item => ARMOR_SLOTS.includes(item?.type);

// Armor from before Armor Health existed has no number saved: it counts as full.
function getArmorHealth(item) {
  return Number.isFinite(item?.armorHealth) ? item.armorHealth : MAX_ARMOR_HEALTH;
}

// What an item is worth with its wear: armor loses value in proportion to its
// missing Armor Health (25/50 = half). Anything else keeps its full price.
// The app works out the same price in armorValue (armor_health.dart).
function priceWithWear(item, fullPrice) {
  if (!isArmor(item)) return fullPrice;
  return Math.floor(fullPrice * getArmorHealth(item) / MAX_ARMOR_HEALTH);
}

// Takes 1 Armor Health off everything the player is wearing, and removes what
// reaches 0. Changes the player object; returns the names of destroyed pieces.
function wearArmor(p) {
  const destroyed = [];
  for (const slot of ARMOR_SLOTS) {
    const item = p[slot];
    if (!item) continue;
    const armorHealth = getArmorHealth(item) - 1;
    if (armorHealth > 0) {
      p[slot] = { ...item, armorHealth };
    } else {
      p[slot] = null;
      p.defense = Math.max(0, (Number(p.defense) || 0) - (Number(item.defense) || 0));
      destroyed.push(item.name);
    }
  }
  return destroyed;
}

// Added to an op's result message. Empty if nothing was destroyed.
function destroyedArmorText(names) {
  return names.map(name => ` Your ${name} wore out and was destroyed.`).join('');
}

// ==================== REPAIRING ====================
// Sent to the app (`init`), so these are the only copy of the numbers.
const ARMOR_REPAIR = {
  skill: ARMOR_REPAIR_SKILL,
  baseChance: 30,       // % chance to succeed at ARMOR_REPAIR_SKILL
  chancePerSkill: 5,    // % added by each Skill point above it, up to 100%
  cost: 200,            // for every attempt, whether it works or not
  cooldownMs: 20 * 60 * 1000, // after every attempt; an ad removes it (armorRepairAd.js)
};

// % chance that a repair works for a player with this much Skill.
function getRepairChance(skill) {
  const extra = (Number(skill) || 0) - ARMOR_REPAIR.skill;
  if (extra < 0) return 0;
  return Math.min(100, ARMOR_REPAIR.baseChance + extra * ARMOR_REPAIR.chancePerSkill);
}

// Tries to bring one piece from the player's inventory back to full Armor Health.
async function handleRepairArmor(db, socket, data) {
  const email = socket.data.email;
  const wanted = data?.item;
  if (!email || !isArmor(wanted) || typeof wanted.name !== 'string') return;

  // Rolled once, so a retried transaction can't change the result.
  const roll = Math.random() * 100;
  const docRef = db.collection('players').doc(email);
  const description = 'Armor Repair';
  try {
    const { player, refused, repaired } = await db.runTransaction(async (t) => {
      const doc = await t.get(docRef);
      if (!doc.exists) return {};
      const p = doc.data();
      if (p.dead) return {};
      const refuse = message => ({ player: p, refused: message });

      const now = Date.now();
      if ((Number(p.skill) || 0) < ARMOR_REPAIR.skill) return refuse(`You need ${ARMOR_REPAIR.skill} Skill to repair armor.`);
      if ((Number(p.armorRepairCooldownUntil) || 0) > now) return refuse('You need to wait before you can repair again.');

      const inventory = Array.isArray(p.inventory) ? p.inventory : [];
      const index = inventory.findIndex(owned => owned?.type === wanted.type && owned.name === wanted.name
        && getArmorHealth(owned) === getArmorHealth(wanted));
      if (index === -1) return refuse('That armor is no longer in your inventory.');
      if (getArmorHealth(inventory[index]) >= MAX_ARMOR_HEALTH) return refuse('That armor is not damaged.');
      if (getAvailableBalance(p) < ARMOR_REPAIR.cost) return refuse(`You need $${ARMOR_REPAIR.cost} to repair armor.`);

      const success = roll < getRepairChance(p.skill);
      if (success) inventory[index] = { ...inventory[index], armorHealth: MAX_ARMOR_HEALTH };
      p.balance -= ARMOR_REPAIR.cost;
      p.armorRepairCooldownUntil = now + ARMOR_REPAIR.cooldownMs;

      t.update(docRef, { inventory, balance: p.balance, armorRepairCooldownUntil: p.armorRepairCooldownUntil });
      t.set(docRef.collection('transactions').doc(), {
        amount: -ARMOR_REPAIR.cost,
        description,
        balanceAfter: Math.round(p.balance),
        timestamp: admin.firestore.FieldValue.serverTimestamp(),
      });
      return { player: p, repaired: success };
    });
    if (!player) return;

    socket.emit('update-stats', prepareForClient(player));
    if (refused) {
      socket.emit('repair-armor-result', { success: false, attempted: false, message: refused });
      return;
    }
    socket.emit('repair-armor-result', {
      success: repaired,
      attempted: true,
      message: repaired ? `${wanted.name.slice(0, 60)} repaired.` : 'The repair failed.',
    });
    const entry = { amount: -ARMOR_REPAIR.cost, description, balanceAfter: Math.round(player.balance) };
    if (hasAdvancedBookkeeping(player)) entry.timestamp = Date.now();
    socket.emit('new-transaction', entry);
  } catch (err) {
    console.error('[ARMOR] Repair failed:', err);
    socket.emit('repair-armor-result', { success: false, attempted: false, message: 'Could not repair the armor. Please try again.' });
  }
}

module.exports = {
  MAX_ARMOR_HEALTH, ARMOR_REPAIR, isArmor, getArmorHealth, priceWithWear, getRepairChance, wearArmor, destroyedArmorText, handleRepairArmor,
};
