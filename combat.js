const admin = require('firebase-admin');
const { logTransaction, getRankTitle, clearCrimeFreezeForPlayer, prepareForClient, RANK_THRESHOLDS, getRankIndex, getAvailableBalance, frozenMoneyNote } = require('./utils');
const { ownershipService } = require('./hospital/services/OwnershipService');
const { unregisterPlayerBonds } = require('./bonds.js');
const { taxiService } = require('./taxi/application/TaxiService');
const { cancelHitExpiry } = require('./hitlistExpiry');
const { releaseTablesOf } = require('./blackjack.js');
const { removeDeadPlayer } = require('./squads.js');
const { armorTemplates } = require('./armor.js');
const { wearArmor } = require('./armor_health');

// ==================== HELPER FUNCTIONS (pure math, no DB) ====================
// Supreme Commander has no XP ceiling, so the bullets formula uses this instead.
// Keep it above General of the Army's top XP (RANK_THRESHOLDS in utils.js), or
// the top rank becomes weaker than the rank below it.
const TOP_RANK_UPPER_BOUND = 68500;

// Fewest bullets any kill can need, whatever the attacker's rank or weapon.
const MIN_BULLETS_BEGGAR = 2000; // target is a Beggar
const MIN_BULLETS = 3000;        // target is any higher rank

// Fewer bullets needed for each of the attacker's marksmanship points, on top of
// the weapon power they add. 0.006 = 0.6%, so 48 points take off 28.8%.
const MARKSMANSHIP_BULLETS_PER_POINT = 0.006;

// Extra bullets needed for each defense point of the gear the target is wearing
// (headwear + armor + footwear). 0.004 = 0.4%, so 50 defense adds 20%.
const ARMOR_BULLETS_PER_DEFENSE = 0.004;

// The target's total worn defense. Read from armorTemplates by item name, not
// from the saved item, because the app sends the item when it is equipped.
function getWornDefense(player) {
  return ['headwear', 'armor', 'footwear'].reduce((sum, slot) => {
    const item = armorTemplates.find(a => a.type === slot && a.name === player[slot]?.name);
    return sum + (item ? item.defense : 0);
  }, 0);
}

// Top XP of the player's rank (from RANK_THRESHOLDS in utils.js).
function getUpperBound(exp) {
  const { maxExp } = RANK_THRESHOLDS[getRankIndex(exp)];
  return Number.isFinite(maxExp) ? maxExp : TOP_RANK_UPPER_BOUND;
}

function calculateBulletsNeeded(p, o, k) {
  if (o <= 0 || k <= 0 || p <= 0) return Infinity;
  const log10 = Math.log10;
  const inner = 10 * log10(k) - 3 * log10(o) - 2.5 * log10(p);
  const term = 1000 * inner;
  let b = 0.25 * term + term - 0.23 * p + 480;
  b = Math.max(b, 0);
  return Math.round(b);
}

// Bullets this attacker needs to kill this target. withoutArmor: the same, if the
// target wore no gear.
function getBulletsToKill(attacker, target, { power, marksmanship }) {
  let b = calculateBulletsNeeded(
    getUpperBound(attacker.experience || 0), power, getUpperBound(target.experience || 0));

  // Before the minimum, so it never makes low ranks cheaper to kill than that.
  b *= 1 - Math.max(0, marksmanship) * MARKSMANSHIP_BULLETS_PER_POINT;

  const targetRank = getRankTitle(target.experience || 0);
  const withoutArmor = Math.round(Math.max(b, targetRank === 'Beggar' ? MIN_BULLETS_BEGGAR : MIN_BULLETS));

  // The target's armor adds bullets on top, so it also helps at the minimum.
  return {
    withoutArmor,
    needed: Math.round(withoutArmor * (1 + getWornDefense(target) * ARMOR_BULLETS_PER_DEFENSE)),
  };
}

// ==================== HELPER: Save dead profile & mark name used + RELEASE HOSPITALS ====================
async function markPlayerAsDead(db, targetData, targetEmail, targetDisplayName, io = null, lootDecisionWindows = null) {
  if (!targetDisplayName) return;

  // Save snapshot for dead profile
  const deadProfile = {
    displayName: targetDisplayName,
    displayNameLower: targetDisplayName.toLowerCase(),
    experience: targetData.experience || 0,
    balance: targetData.balance || 0,
    headwear: targetData.headwear || null,
    armor: targetData.armor || null,
    footwear: targetData.footwear || null,
    weapon: targetData.weapon || null,
    overallPower: targetData.overallPower || 0,
    deathTime: admin.firestore.FieldValue.serverTimestamp(),
  };
  await db.collection('deadProfiles').doc(targetDisplayName.toLowerCase()).set(deadProfile);

  // Mark name as permanently used
  await db.collection('usedNames').doc(targetDisplayName.toLowerCase()).set({
    name: targetDisplayName,
    taken: true,
    takenAt: admin.firestore.FieldValue.serverTimestamp()
  });

  // Whose name it was, only for deleting the account later (accountDeletion.js).
  // Kept apart because players can see deadProfiles.
  await db.collection('accountNames').doc(targetDisplayName.toLowerCase()).set({ email: targetEmail });

  // ==================== RELEASE ALL PRIVATE HOSPITALS OWNED BY THIS PLAYER ====================
  try {
    await ownershipService.releaseAllOf(targetEmail); // also tells every player
  } catch (error) {
    console.error('[DEATH] Error releasing hospitals:', error);
  }

  // ==================== RELEASE BLACKJACK TABLES ON DEATH ====================
  try {
    await releaseTablesOf(db, targetEmail, io);
  } catch (error) {
    console.error('[DEATH] Error releasing blackjack tables:', error);
  }

  // ==================== LEAVE THE SQUAD ON DEATH ====================
  try {
    await removeDeadPlayer(db, targetEmail, io);
    if (targetData) targetData.squadId = null;
  } catch (error) {
    console.error('[DEATH] Error removing from squad:', error);
  }

  // ==================== CLEAR PROPERTY TAX STATE ON DEATH ====================
  try {
  await db.collection('players').doc(targetEmail).update({
    propertyTaxUnpaidBill: admin.firestore.FieldValue.delete(),
    propertyTaxFreezeAt: admin.firestore.FieldValue.delete(),
    propertyTaxLastProcessedWeek: admin.firestore.FieldValue.delete(),
    propertyTaxTrailingAlreadyAdded: admin.firestore.FieldValue.delete(),
    propertyTaxGraceIncomeSnapshot: admin.firestore.FieldValue.delete(),
    currentPeriodPropertyIncome: admin.firestore.FieldValue.delete(),
    propertyIncomeTicks: admin.firestore.FieldValue.delete(),   // ← ADD THIS
  });
  console.log(`[DEATH] Cleared property tax state for ${targetDisplayName}`);
} catch (err) {
  console.error('[DEATH] Failed to clear property tax state:', err.message || err);
}

  // ==================== CLEAR TAXI BUSINESS ON DEATH ====================
  try {
    await taxiService.resetPlayer(targetEmail);
  } catch (error) {
    console.error('[DEATH] Error clearing taxi business:', error);
  }

  // ==================== CLEAR ALL BONDS ON DEATH ====================
  try {
    await db.collection('players').doc(targetEmail).update({
      ownedBonds: [],
      hasActiveBonds: false,
      nextBondPaymentTime: null,
      bondMarket: [],
      bondMarketCooldownEnd: null
    });

    // Keep the in-memory object consistent for the later update-stats emit
    if (targetData) {
      targetData.ownedBonds = [];
      targetData.hasActiveBonds = false;
      targetData.nextBondPaymentTime = null;
      targetData.bondMarket = [];
      targetData.bondMarketCooldownEnd = null;
    }

    // Immediately remove from the in-memory scheduler so no further payments fire
    unregisterPlayerBonds(targetEmail);

    console.log(`[DEATH] Cleared all bonds for ${targetDisplayName}`);
  } catch (err) {
    console.error('[DEATH] Failed to clear bonds:', err.message || err);
  }

  // ==================== CLEAR HEALING / STAMINA STATE ON DEATH ====================
  try {
    await db.collection('players').doc(targetEmail).update({
      healingEndTime: 0,
      usedAdForHealing: false,
      enhancedStaminaEndTime: 0
    });

    // Keep the in-memory object consistent for the later update-stats emit
    if (targetData) {
      targetData.healingEndTime = 0;
      targetData.usedAdForHealing = false;
      targetData.enhancedStaminaEndTime = 0;
    }

    console.log(`[DEATH] Cleared healing and stamina state for ${targetDisplayName}`);
  } catch (err) {
    console.error('[DEATH] Failed to clear healing/stamina state:', err.message || err);
  }

  console.log(`[DEATH] ${targetDisplayName} marked as dead and all assets released`);

  // ==================== DEATH GUARD: Clean up any active justice/loot decisions ====================
  if (targetDisplayName) {
    try {
      // 1. If this dead player was a CRIMINAL in a justice decision → unfreeze their loot
      await clearCrimeFreezeForPlayer(db, targetEmail, true);

      // 2. If this dead player was a WITNESS who had a pending loot decision → clear it from their DB
      await db.collection('players').doc(targetEmail).update({
        pendingLootDecision: admin.firestore.FieldValue.delete()
      }).catch(() => {
        // Ignore error if field didn't exist
      });

      console.log(`[DEATH GUARD] Cleaned justice state for dead player: ${targetDisplayName}`);

      // === If this dead player was a WITNESS with an active loot decision ===
      if (lootDecisionWindows && targetDisplayName) {
        const decision = lootDecisionWindows.get(targetDisplayName);
        if (decision) {
          if (decision.timeoutId) {
            clearTimeout(decision.timeoutId);
            console.log(`[DEATH GUARD] Cancelled pending loot decision timeout for dead witness ${targetDisplayName}`);
          }
          if (decision.perpetrator) {
            clearCrimeFreezeForPlayer(db, decision.perpetrator).catch(err => {
              console.error(`[DEATH GUARD] Failed to unfreeze criminal ${decision.perpetrator} after witness ${targetDisplayName} died:`, err);
            });
            console.log(`[DEATH GUARD] Unfroze criminal ${decision.perpetrator} because witness ${targetDisplayName} died`);
          }
          lootDecisionWindows.delete(targetDisplayName);
        }
      }
    } catch (err) {
      console.error('[DEATH GUARD ERROR]', err);
    }
  }
}

// The target's armor helped them survive, so it loses Armor Health.
async function wearTargetArmor(db, targetDocRef, targetName, onlineSockets) {
  const target = await db.runTransaction(async (t) => {
    const doc = await t.get(targetDocRef);
    const p = doc.exists ? doc.data() : null;
    // They may have died (or started a new life) in the meantime
    if (!p || p.dead || p.displayName !== targetName) return null;
    if (!p.headwear && !p.armor && !p.footwear) return null;
    wearArmor(p);
    t.update(targetDocRef, {
      headwear: p.headwear || null,
      armor: p.armor || null,
      footwear: p.footwear || null,
      defense: p.defense || 0,
    });
    return p;
  });
  const targetSocket = target && onlineSockets.get(targetName);
  if (targetSocket) targetSocket.emit('update-stats', prepareForClient(target));
}

// ==================== MAIN HANDLER ====================
// One attempt at a time per player. Otherwise several sent at the same moment
// would all pass the bullet check with the same bullets.
const killsInProgress = new Set(); // attacker emails

async function handleKillAttempt(db, socket, data, deps) {
  const email = socket.data.email;
  if (killsInProgress.has(email)) return;
  killsInProgress.add(email);
  try {
    await runKillAttempt(db, socket, data, deps);
  } finally {
    killsInProgress.delete(email);
  }
}

async function runKillAttempt(db, socket, data, deps) {
  const { onlineSockets, removeFromOnlineList, io } = deps;

  const attackerEmail = socket.data.email;
  if (!attackerEmail || typeof data?.target !== 'string' || !Number.isInteger(data.bullets) || data.bullets <= 0) {
    socket.emit('kill-result', { success: false, message: 'Invalid kill attempt.' });
    return;
  }

  // Get attacker
  const attackerDocRef = db.collection('players').doc(attackerEmail);
  const attackerDoc = await attackerDocRef.get();
  if (!attackerDoc.exists) {
    socket.emit('kill-result', { success: false, message: 'Attacker profile not found.' });
    return;
  }
  let attacker = attackerDoc.data();

  // Checks
  if (getAvailableBalance(attacker) < 10000) {
    socket.emit('kill-result', { success: false, message: `Not enough balance for mobilizing costs${frozenMoneyNote(attacker, 10000)}.` });
    return;
  }
  if (!attacker.weapon || attacker.overallPower <= 0) {
    socket.emit('kill-result', { success: false, message: 'You must equip a weapon.' });
    return;
  }

  // The app checks this too, but a modified app could send any number.
  if (data.bullets > (attacker.bullets || 0)) {
    socket.emit('kill-result', { success: false, message: 'You do not have that many bullets.' });
    return;
  }

  // Find target
  const targetQuery = await db.collection('players').where('displayName', '==', data.target).limit(1).get();
  if (targetQuery.empty) {
    socket.emit('kill-result', { success: false, message: 'Target not found.' });
    return;
  }
  const targetDocRef = targetQuery.docs[0].ref;
  let target = targetQuery.docs[0].data();
  const targetEmail = targetQuery.docs[0].id;

  if (targetEmail === attackerEmail) {
    socket.emit('kill-result', { success: false, message: 'You cannot kill yourself.' });
    return;
  }

  if (target.dead) {
    socket.emit('kill-result', { success: false, message: 'Target is already dead.' });
    return;
  }

  // Bullet calculation
  const { needed: b, withoutArmor: bulletsWithoutArmor } = getBulletsToKill(attacker, target, {
    power: attacker.overallPower || 0,
    marksmanship: attacker.marksmanship || 0,
  });

  // Pay the mobilizing cost and the bullets now, with a fresh look at the player.
  // Everything below only adds to what is saved, so it can't undo something the
  // player does while the kill is worked out (like moving a vehicle).
  const paid = await db.runTransaction(async (t) => {
    const p = (await t.get(attackerDocRef)).data();
    if (!p || getAvailableBalance(p) < 10000 || data.bullets > (p.bullets || 0)) return null;
    t.update(attackerDocRef, { balance: p.balance - 10000, bullets: p.bullets - data.bullets });
    return p; // as it was before paying
  });
  if (!paid) {
    socket.emit('kill-result', { success: false, message: 'You no longer have enough money or bullets.' });
    return;
  }
  await logTransaction(socket, -10000, 'Mobilizing for Kill', paid, attackerDocRef);

  let success = false;
  let message = '';

  if (data.bullets >= b) {
    success = true;
    message = 'Kill successful! Target eliminated.';

    // With the same bullets but no marksmanship, this kill would have failed
    const { needed: withoutMarksmanship } = getBulletsToKill(attacker, target, {
      power: attacker.weapon.power || 0,
      marksmanship: 0,
    });
    if ((attacker.marksmanship || 0) > 0 && data.bullets < withoutMarksmanship) {
      message += ' You only had enough bullets thanks to your Marksmanship.';
    }

    // === DEATH LOGIC ===
    await markPlayerAsDead(db, target, targetEmail, data.target, io, deps.lootDecisionWindows);

    target.dead = true;
    target.health = 0;
    target.displayName = null;
    target.displayNameLower = null;

    removeFromOnlineList(data.target);

    await targetDocRef.update({ 
      dead: true, 
      health: 0,
      displayName: null,
      displayNameLower: null 
    });

    // Notify target if online
    const targetSocket = onlineSockets.get(data.target);
    if (targetSocket) {
      targetSocket.emit('player-died');
      targetSocket.emit('update-stats', prepareForClient(target));
    }

    // === BOUNTY PAYOUT ===
    const hitQuery = await db.collection('hitlist')
      .where('target', '==', data.target)
      .where('active', '==', true)
      .limit(1)
      .get();

    if (!hitQuery.empty) {
      const hitDoc = hitQuery.docs[0];
      const hitData = hitDoc.data();
      const beforeReward = await db.runTransaction(async (t) => {
        const p = (await t.get(attackerDocRef)).data();
        t.update(attackerDocRef, { balance: (p.balance || 0) + hitData.reward });
        return p;
      });
      await logTransaction(socket, hitData.reward, `Bounty Claimed on ${data.target}`, beforeReward, attackerDocRef);
      await hitDoc.ref.update({ active: false });
      cancelHitExpiry(hitDoc.id);
      socket.emit('hit-claimed', { target: data.target, reward: hitData.reward });
    }

    await attackerDocRef.update({ kills: admin.firestore.FieldValue.increment(1) });

  } else {
    success = false;
    message = data.bullets >= bulletsWithoutArmor
      ? "Kill unsuccessful. The target's armor saved them. Bullets deducted."
      : 'Kill unsuccessful. Bullets deducted.';
    try {
      await wearTargetArmor(db, targetDocRef, data.target, onlineSockets);
    } catch (err) {
      console.error('[COMBAT] Could not wear down the target\'s armor:', err);
    }
  }

  // Send result
  attacker = (await attackerDocRef.get()).data();
  socket.emit('kill-result', { success, message });
  socket.emit('update-stats', prepareForClient(attacker));
}

module.exports = { 
  handleKillAttempt,
  markPlayerAsDead,
  getUpperBound,
  calculateBulletsNeeded 
};
