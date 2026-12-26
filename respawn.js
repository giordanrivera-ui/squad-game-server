const admin = require('firebase-admin');
const { prepareForClient } = require('./utils');
const { taxiService } = require('./taxi/application/TaxiService');
const { stopBountyRefunds } = require('./bounties');
const { removeDeadPlayer } = require('./squads.js');
const { leaveSpecialOpOnDeath } = require('./specialOperations.js');

function registerRespawnHandler(socket, { db, io, normalLocations, getRankTitle, cleanupJusticeDecisionsForDeadCriminal }) {
  
  socket.on('respawn', async () => {
    const email = socket.data.email;
    if (!email) return;

    const docRef = db.collection('players').doc(email);
    const doc = await docRef.get();
    if (!doc.exists) return;

    let p = doc.data();

    if (p.dead) {
      const oldName = p.displayName;

      if (oldName) {
        // Save dead profile snapshot
        const deadProfile = {
          displayName: oldName,
          displayNameLower: oldName.toLowerCase(),
          experience: p.experience || 0,
          balance: p.balance || 0,
          headwear: p.headwear || null,
          armor: p.armor || null,
          footwear: p.footwear || null,
          weapon: p.weapon || null,
          overallPower: p.overallPower || 0,
          deathTime: admin.firestore.FieldValue.serverTimestamp(),
          originalEmail: email
        };
        await db.collection('deadProfiles').doc(oldName.toLowerCase()).set(deadProfile);

        // Add old name to usedNames
        await db.collection('usedNames').doc(oldName.toLowerCase()).set({
          name: oldName,
          taken: true,
          originalEmail: email,
          takenAt: admin.firestore.FieldValue.serverTimestamp()
        });
      }

      // Wipe the old taxi business (also done on death; this covers players
      // who died before that existed).
      try {
        await taxiService.resetPlayer(email);
      } catch (err) {
        console.error('[RESPAWN] Error clearing taxi business:', err);
      }

      // Same for their squad, so the new character has no access to its bank
      await removeDeadPlayer(db, email, io);

      // And their special op: their spot in a crew, or the whole operation if they led it
      await leaveSpecialOpOnDeath(db, email, oldName, io);

      // Bounties of the old character must not pay out to the new one
      await stopBountyRefunds(db, email);

      // Wipe old transaction history
      const txSnapshot = await docRef.collection('transactions').get();
      if (!txSnapshot.empty) {
        const batch = db.batch();
        txSnapshot.docs.forEach((txDoc) => batch.delete(txDoc.ref));
        await batch.commit();
      }

      // Reset player to default state
      const randomLocation = normalLocations[Math.floor(Math.random() * normalLocations.length)];

      // The bunker (bunker.js) is not in this list, so it goes to the new character
      const newLife = {
        balance: 0,
        squadId: null,
        health: 100,
        maxHealth: 100,
        bullets: 0,
        lastRob: 0,
        displayName: null,
        displayNameLower: null,
        location: randomLocation,
        experience: 0,
        intelligence: 0,
        skill: 0,
        strength: 0,
        physicalToll: 0,
        marksmanship: 0,
        stealth: 0,
        defense: 0,
        kills: 0,
        photoURL: '',
        inventory: [],
        headwear: null,
        armor: null,
        footwear: null,
        overallPower: 0,
        weapon: null,
        lastLowLevelOp: 0,
        lastMidLevelOp: 0,
        lastHighLevelOp: 0,
        sellBanEndTime: 0,
        armorRepairCooldownUntil: 0,
        prisonEndTime: 0,
        ownedBonds: [],
        ownedProperties: [],
        lastIncomeClaim: Date.now(),
        propertyClaims: [],
        showArmor: true,
        showWeapon: true,
        hasBrokenBone: false,
        bonePenaltyEndTimeLow: 0,
        bonePenaltyEndTimeMid: 0,
        bonePenaltyEndTimeHigh: 0,
        dead: false,
        healingEndTime: 0,
        usedAdForHealing: false,
        enhancedStaminaEndTime: 0,
        maxHealthBoost: 0,
        maxHealthBoostEndTime: 0,
        ownedUpgrades: {},
        unallocatedAttributePoints: 0,
        innatePower: false,              // the new character has new DNA (see dna.js)
        innatePowerIntro: null,
        crewLeaderBonus: false,
        reliableItemUse: false,
        innateMaxHealth: 0,
        bpc157Uses: 0,
        epinephrineUses: 0,
        activeSpecialOperation: null,
        activeSpecialOperationParty: null,
        specialOpCooldownUntil: 0,       // new character starts with no special op cooldown
        specialOpCooldownAdUsed: false,
        completedCourses: [],
        locationVisits: {},              // achievements start over with a new character
        specialOpsCompleted: 0,
        biggestBlackjackWin: 0,
        martialArt: null,
        pendingLootDecision: null,
        // Clear property tax state so the new life starts clean
        propertyTaxUnpaidBill: 0,
        propertyTaxFreezeAt: null,
        propertyTaxLastProcessedWeek: null,
        propertyTaxTrailingAlreadyAdded: false,
        propertyTaxGraceIncomeSnapshot: null,
        currentPeriodPropertyIncome: null,
        propertyIncomeTicks: [],
      };

      newLife.rank = getRankTitle(0);

      // With a fresh look at the player: a second 'respawn' that finishes late must not
      // reset the new character, or put back what they already took out of the bunker.
      const player = await db.runTransaction(async (t) => {
        const fresh = (await t.get(docRef)).data();
        if (!fresh?.dead) return null;
        const reborn = { ...fresh, ...newLife };
        t.set(docRef, reborn);
        return reborn;
      });
      if (player) socket.emit('update-stats', prepareForClient(player));
    }
  });
}

module.exports = { registerRespawnHandler };
