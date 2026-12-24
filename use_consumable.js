// use_consumable.js
// Shared by items that are used straight from the inventory (use_epinephrine.js and
// use_bpc157.js). The item is used up; it works by chance or deals damage.
//
// An item is described by:
//   name        item name in the inventory
//   label       how messages call it
//   event       socket event, answered with `<event>-result`
//   countField  player field that counts the successful uses
//   settings    { successChance: { quality: 0-1 }, failDamage }
//   checkActive (p, now) => a message if it can't be used now because it still works
//   applySuccess(p, now) changes p and returns the changed fields
//   successMessage
//   onUsed      optional ({ email, success, player }) after a use was saved

const { prepareForClient } = require('./utils');
const { markPlayerAsDead } = require('./combat.js');
const { takeDamage } = require('./guard_decision');
const { RELIABLE_USE_CHANCE } = require('./dna.js');

class UseError extends Error {}

// Uses up one item of this quality. Returns { success, died, displayName, player }.
async function useConsumable(db, email, quality, item, { random = Math.random } = {}) {
  const { successChance, failDamage } = item.settings;
  const chance = Object.hasOwn(successChance, quality) ? successChance[quality] : null;
  if (chance === null) throw new UseError(`That ${item.label} cannot be used.`);

  // Rolled once, so a retried transaction can't change the result.
  const roll = random();
  const docRef = db.collection('players').doc(email);

  return db.runTransaction(async (t) => {
    const doc = await t.get(docRef);
    if (!doc.exists) throw new UseError('Your player profile was not found.');
    const p = doc.data();
    const now = Date.now();
    const success = roll < (p.reliableItemUse ? RELIABLE_USE_CHANCE : chance);

    if (p.dead) throw new UseError('You are dead.');
    const activeMessage = item.checkActive(p, now);
    if (activeMessage) throw new UseError(activeMessage);

    const inventory = [...(p.inventory || [])];
    const matches = (i) => i?.name === item.name && (i.quality ?? 1) === Number(quality);
    const index = inventory.findIndex(i => matches(i) && !(i.frozenUntil > now));
    if (index === -1) {
      throw new UseError(inventory.some(matches)
        ? 'You cannot use items stolen from a recent crime yet.'
        : `You no longer have that ${item.label}.`);
    }
    inventory.splice(index, 1);
    p.inventory = inventory;

    const update = { inventory };
    const displayName = p.displayName;
    let died = false;
    if (success) {
      Object.assign(update, item.applySuccess(p, now));
      p[item.countField] = (Number(p[item.countField]) || 0) + 1;
      update[item.countField] = p[item.countField];
    } else {
      p.health = p.health ?? 100;
      died = takeDamage(p, failDamage);
      update.health = p.health;
      if (died) Object.assign(update, { dead: true, displayName: null, displayNameLower: null });
    }
    t.update(docRef, update);
    return { success, died, displayName, player: p };
  });
}

function registerUseHandler(socket, item, { db, io, removeFromOnlineList, checkGene }) {
  socket.on(item.event, async (data) => {
    const email = socket.data.email;
    if (!email) return;
    try {
      const { success, died, displayName, player } = await useConsumable(db, email, data?.quality, item);
      item.onUsed?.({ email, success, player });
      socket.emit(`${item.event}-result`, {
        success,
        died,
        message: success ? item.successMessage : `Bad reaction! You lost ${item.settings.failDamage} health.`,
      });
      socket.emit('update-stats', prepareForClient(player));
      if (success) await checkGene(socket, email, player);

      if (died) {
        removeFromOnlineList(displayName);
        await markPlayerAsDead(db, player, email, displayName, io);
        socket.emit('player-died');
      }
    } catch (err) {
      if (!(err instanceof UseError)) console.error(`[${item.event}] Use failed:`, err);
      socket.emit(`${item.event}-result`, {
        success: false,
        died: false,
        message: err instanceof UseError ? err.message : `Could not use the ${item.label}. Please try again.`,
      });
    }
  });
}

module.exports = { useConsumable, registerUseHandler };
