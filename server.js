const { UPGRADE_COSTS, UPGRADE_BOOSTS } = require("./properties/constants");
const { getNextPayouts } = require("./properties/PropertyCalculator");
const { getNextPropertyTaxBillAt, getCurrentPeriodPropertyIncome } = require("./properties/PropertyTaxCalculator");
const { handleAllocateAttribute } = require('./attributes.js');
const { protectSocket, protectBackgroundWork } = require('./safety_net.js');
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const admin = require('firebase-admin');
protectBackgroundWork();
const app = express();
const server = http.createServer(app);


const io = new Server(server, { 
  cors: { origin: "https://squadgame.com" },
  pingTimeout: 10000,  // 10 sec timeout before disconnect
  pingInterval: 5000   // Ping every 5 sec to check alive
});

const { connectRedis } = require('./redis.js');   // ← adjust path if redis.js is in a different folder
const { logTransaction, getRankTitle, getRankTableForClient, addExperienceAndGrantPoints, getAvailableBalance, cleanupExpiredCrimeFreeze, clearCrimeFreezeForPlayer, changedFields, hasBookkeeping, prepareForClient, isItemFrozen } = require('./utils');
const { properties, handleBuyProperty, handleBuyUpgrade, handleClaimIncome, handlePayPropertyTax, handleSetTaxReminder, getTaxRemindersForClient,
  rebuildPropertyScheduler, startPropertyScheduler, startPropertyTaxReminders, processOverduePropertiesForPlayer,
  claimIntervalMs } = require('./properties');
const { handleKillAttempt, markPlayerAsDead } = require('./combat.js');
const { handleExecuteOperation, getOpCashForClient } = require('./operations.js');
const { getPrisonChanceForClient } = require('./operations_prison_chance');
const { handleGuardDecision, recoverGuardDecision } = require('./guard_decision.js');
const { handleRequestBondMarket, handleRefreshBondMarket, handleBuyBond, startBondScheduler, rebuildBondScheduler, processOverdueForPlayer } = require('./bonds.js');
const { weaponTemplates, handleRequestWeapons, handlePurchaseWeapons } = require('./weapons.js');
const { vehicleTemplates, handleRequestVehicles, handlePurchaseVehicles } = require('./vehicles.js');
const { startTaxiScheduler, registerTaxiHandlers, taxiService, scheduler } = require('./taxi');
const { startHospitalMaintenanceChecker, ENHANCED_STAMINA_RESEARCH, ENHANCED_CONSTITUTION_RESEARCH, handleUpdateHospitalStaminaCost, handleUpdateHospitalConstitutionCost, handlePurchaseEnhancedStamina, 
  handleSetSelectedEpinephrineQuality, registerHospitalHandlers,initializeHospitalSystem,getAllHospitalOwnership,
  catchUpHospitalMaintenanceForOwner} = require('./hospital.js');
const { hospitalCounts } = require('./hospital_constants.js');
const { handleInitiateSpecialOp, handleExecuteSpecialOp, handleCancelSpecialOp, handleAssignSpecialWeapon, handleAcceptSpecialOpInvite, handleDeclineSpecialOpInvite, syncPartyMemberRank, handleLeaveSpecialOp, syncPartyMemberMarksmanship, syncPartyTeamSynergy, handleSpecialOpAdStart, handleVerifiedSpecialOpAd, handleUnverifiedSpecialOpAd } = require('./specialOperations.js');
const { verifySsvQuery } = require('./adVerification.js');
const { SELL_BAN_AD_PURPOSE, handleSellBanAdStart, handleVerifiedSellBanAd, handleUnverifiedSellBanAd } = require('./sellBanAd.js');
const { handleRequestCourses, handlePurchaseCourse, startCourseEffectScheduler, handleCourseCompleted, catchUpCourseEffectsOnConnect, registerCourseHandlers } = require('./courses.js');
const { normalLocations, travelCosts, handleTravel, handleInitiateTravel, handleConfirmTravel } = require('./travel.js');
const { registerFitnessHandlers, updateMaxHealth } = require('./fitness.js');
const { handleAddTestExp, handleAddTestMoney, handleAddTestBullets, handleResetMartialArt, handleGiveTestWeapon, handleResetSpecialOpCooldown } = require('./test_handlers');
const { handleDevUnlock, requireDevAccess } = require('./devAccess');
const { registerRespawnHandler } = require('./respawn.js');
const { getDna, activateGeneIfReady, RELIABLE_USE_CHANCE } = require('./dna.js');
const { registerSellHandlers } = require('./sell.js');
const { registerBunkerHandlers } = require('./bunker.js');
const { registerBlackjackHandlers } = require('./blackjack.js');
const { startBlackjackGames } = require('./blackjackGame.js');
const { registerUseEpinephrineHandler, EPINEPHRINE_USE } = require('./use_epinephrine.js');
const { registerUseBpc157Handler, startBpc157Boosts, BPC157_USE } = require('./use_bpc157.js');
const { CONSUMABLE_PRICES } = require('./consumable_prices.js');
const { registerSquadHandlers, sendCommandNeeded } = require('./squads.js');
const Human = require('./human');
const { setupPeterTheBeggar } = require('./peterthebeggar.js');
const { startHitExpiry } = require('./hitlistExpiry');
const { handlePlaceHit } = require('./bounties');
const { isBeingDeleted, accountExists, handleDeleteAccount } = require('./accountDeletion');
const { registerAccountDeletionPage } = require('./accountDeletionPage');
const { registerPrivacyPolicyPage } = require('./privacyPolicyPage');
const { registerTermsPage, getTermsToAccept, saveAcceptedTerms } = require('./termsOfUse');
const { registerPublicPlayerHandlers, hideEmailsInCrew } = require('./publicPlayers');
const { registerDeliverJusticeHandlers, cleanupExpiredLootDecision, processLootDecision } = require('./deliver_justice');
const registerPrivateMessaging = require('./privateMessages');
const { registerChatSafetyHandlers, sendBlockedPlayers } = require('./chatSafety');
const { handleUpdateProfile, handleUpdateVisibility } = require('./profile.js');
const { imprisonedPlayers, startPrisonSystem, handleRequestPrisonList, handleAttemptRescue } = require('./prison');
const { handleRequestArmor, handlePurchaseArmor } = require('./armor');
const { handleRepairArmor, ARMOR_REPAIR } = require('./armor_health');
const { ARMOR_REPAIR_AD_PURPOSE, handleArmorRepairAdStart, handleVerifiedArmorRepairAd, handleUnverifiedArmorRepairAd } = require('./armorRepairAd');

// Firebase Admin
const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
admin.initializeApp({
  credential: admin.credential.cert(serviceAccount)
});

const db = admin.firestore();

// ==================== INNATE POWER (GENES, see dna.js) ====================
// Call after a stat went up. If that activated the player's gene, sends them the
// rewards, and updates the crew power if they are leading a special op.
async function checkGene(socket, email, player) {
  const changes = await activateGeneIfReady(db, email, player);
  if (!changes) return;
  socket.emit('update-stats', changes);
  if (player.activeSpecialOperationParty?.leaderEmail === email) {
    await syncPartyTeamSynergy(db, email, { onlineSockets });
  }
}

// ==================== MARKSMANSHIP BONUS HELPER ====================
// +1% overall power per Marksmanship point (only when weapon equipped)
function recalculateOverallPower(p) {
  if (!p.weapon || !p.weapon.power) {
    p.overallPower = 0;
    return p;
  }
  const marksmanship = p.marksmanship || 0;
  const bonus = 1 + (marksmanship / 100);
  p.overallPower = Math.round(p.weapon.power * bonus);
  return p;
}

// ==================== EQUIPMENT SLOTS ====================
// The only player fields equip/unequip may change. The app sends the slot name,
// so without this check a fake request could overwrite any field (e.g. prison time).
const EQUIPMENT_SLOTS = ['weapon', 'headwear', 'armor', 'footwear'];

// Finds the item the app asked for among the items the player really owns.
// The app's version is only used to pick which one, never for its power or
// defense, because a modified app could send any numbers.
// Items stolen from a recent crime don't count until the witness has decided.
// Returns its place in the inventory, or -1 if there is none to equip.
function findOwnedItem(inventory, slot, wanted) {
  const sameDetails = (owned) =>
    ['power', 'defense', 'armorHealth', 'value'].filter(key => owned[key] === wanted[key]).length;

  let best = -1;
  inventory.forEach((owned, i) => {
    if (owned?.type !== slot || owned.name !== wanted.name || isItemFrozen(owned)) return;
    if (best === -1 || sameDetails(owned) > sameDetails(inventory[best])) best = i;
  });
  return best;
}

// ==================== ONLINE LIST HELPER ====================
function removeFromOnlineList(displayName) {
  if (!displayName) return;
  onlinePlayers.delete(displayName);
  onlineSockets.delete(displayName);
  io.emit('online-players', Array.from(onlinePlayers));
  console.log(`[SERVER] ${displayName} removed from online list (death or cleanup)`);
}

// ==================== GLOBAL STATE ====================
// The prisoner list (imprisonedPlayers) lives in prison.js.
const crimeAlertCooldowns = new Map(); // Key: displayName, Value: cooldownEndTime
const crimeWitnessOpportunities = new Map();
const lootDecisionWindows = new Map();
const humans = new Map();
const operationRateLimits = new Map();

const OPERATION_RATE_LIMIT = 8;          // max events
const OPERATION_RATE_WINDOW_MS = 10000;  // per 10 seconds

function checkOperationRateLimit(email) {
  if (!email) return false;

  const now = Date.now();
  let entry = operationRateLimits.get(email);

  if (!entry || now >= entry.resetAt) {
    // New window
    entry = { count: 1, resetAt: now + OPERATION_RATE_WINDOW_MS };
    operationRateLimits.set(email, entry);
    return true;
  }

  if (entry.count >= OPERATION_RATE_LIMIT) {
    return false; // over limit
  }

  entry.count += 1;
  return true;
}

// Periodic cleanup so the Map doesn't grow forever
setInterval(() => {
  const now = Date.now();
  for (const [email, entry] of operationRateLimits) {
    if (now >= entry.resetAt) {
      operationRateLimits.delete(email);
    }
  }
}, 60000);

// ==================== HUMAN FIRESTORE HELPERS ====================
async function saveHumanToFirestore(human) {
  if (!human || !human.name) return;

  try {
    const docId = human.name.toLowerCase().replace(/ /g, '-'); // e.g. "peter-the-beggar"
    await db.collection('humans').doc(docId).set(human.toFirestore());
    console.log(`[HUMANS] Saved ${human.name} to Firestore`);
  } catch (err) {
    console.error('[HUMANS] Failed to save to Firestore:', err);
  }
}

// ==================== AUTO-CLEANUP EXPIRED HITS ====================
// Each active hit has its own expiry timer (see hitlistExpiry.js), started in
// the startup block below and when a hit is placed.

// ==================== CLEANUP EXPIRED JUSTICE OPPORTUNITIES ====================
setInterval(() => {
    const now = Date.now();
    let cleaned = 0;

    for (const [witnessName, opportunities] of crimeWitnessOpportunities.entries()) {
        for (const [perpetrator, opportunityData] of opportunities.entries()) {
    // Support both old format (just a number) and new format (an object)
    const expiry = typeof opportunityData === 'number' 
        ? opportunityData 
        : opportunityData.expiry;

    if (expiry <= now) {
                opportunities.delete(perpetrator);
                cleaned++;
            }
        }
        if (opportunities.size === 0) {
            crimeWitnessOpportunities.delete(witnessName);
        }
    }

    if (cleaned > 0) {
        console.log(`[JUSTICE] Cleaned up ${cleaned} expired justice opportunities (freeze ends naturally after 17s)`);
    }
}, 30000);

// ==================== CLEANUP EXPIRED LOOT DECISIONS ====================
setInterval(async () => {
  try {
    const now = Date.now();
    const snapshot = await db.collection('players')
      .where('pendingLootDecision.expiry', '<', now)
      .get();

    for (const doc of snapshot.docs) {
      const decision = doc.data().pendingLootDecision;
      if (!decision) continue;

      const witnessName = doc.data().displayName;

      if (lootDecisionWindows.has(witnessName)) {
        continue;
      }

      await cleanupExpiredLootDecision(witnessName, decision, db);

      await doc.ref.update({
        pendingLootDecision: admin.firestore.FieldValue.delete()
      });
    }
  } catch (err) {
    console.error('[LOOT] Error in expired decision cleanup:', err);
  }
}, 30000);

const hospitalOwnershipRef = db.collection('hospitals');

// ==================== Clean up any frozen money/items left over after a server restart ====================
// This runs only ONCE when the server starts.
// It finds any criminal who still has frozen loot from before the restart and unfreezes them.
// This fixes the "orphaned freeze" problem.
async function cleanupOrphanedCrimeFreezesOnStartup() {
  console.log('[STARTUP] Checking for any leftover frozen crime loot from before restart...');

  try {
    // Ask the database: "Give me all players who have a crimeFreezeUntil time in the future"
    const now = Date.now();
    const snapshot = await db.collection('players')
      .where('crimeFreezeUntil', '>', now)
      .get();

    if (snapshot.empty) {
      console.log('[STARTUP] No leftover frozen loot found. Everything is clean.');
      return;
    }

    console.log(`[STARTUP] Found ${snapshot.size} player(s) with leftover frozen loot. Clearing them now...`);

    // For every player we found, unfreeze them
    for (const doc of snapshot.docs) {
      const displayName = doc.data().displayName;
      if (displayName) {
        await clearCrimeFreezeForPlayer(displayName);
        console.log(`[STARTUP] Cleared frozen loot for ${displayName}`);
      }
    }

    console.log('[STARTUP] Finished clearing leftover frozen loot.');
  } catch (err) {
    console.error('[STARTUP] Error while cleaning leftover frozen loot:', err);
  }
}

// Call the function when server starts
startPrisonSystem(db, io).catch(console.error);
cleanupOrphanedCrimeFreezesOnStartup().catch(console.error);

// ==================== ONLINE PLAYERS TRACKING ====================
const onlinePlayers = new Set();
const onlineSockets = new Map();

// ==================== START ALL AUTO-CHECKERS ====================
(async () => {
  try {
    await connectRedis();
    
    await initializeHospitalSystem(db, io);

    await rebuildBondScheduler(db);
    startBondScheduler(db, { onlineSockets });

    await rebuildPropertyScheduler(db);
    startPropertyScheduler(db, { onlineSockets });
    startPropertyTaxReminders(db);

    try {
      await startCourseEffectScheduler(db, { onlineSockets, syncPartyTeamSynergy });
    } catch (err) {
      console.error('[COURSE] Effect scheduler failed to start:', err.message || err);
    }

    await startTaxiScheduler(db, { onlineSockets });
    await startHitExpiry(db, { io, onlineSockets });
    await startBlackjackGames(db, io);
    await startBpc157Boosts(db, io);
    startHospitalMaintenanceChecker(db, { onlineSockets, io });

    // Catch up any maintenance that became due while the server was down
    await catchUpHospitalMaintenanceForOwner(null);

    // Schedule precise timers for hospitals that still have a future due time
    const { maintenanceService } = require('./hospital/services/MaintenanceService');
    maintenanceService.scheduleAllFuture();
  } catch (err) {
    console.error('[STARTUP] Failed to start auto-checkers:', err);
  }
})();

const timeFormatter = new Intl.DateTimeFormat('en-GB', { 
  timeZone: 'Europe/London', 
  hour: '2-digit', 
  minute: '2-digit', 
  hour12: false 
});

setInterval(() => {
  io.emit('time', {
    formatted: timeFormatter.format(new Date()),
    serverTime: Date.now()
  });
}, 30000);

io.on('connection', (socket) => {
  protectSocket(socket); // must stay first: covers every socket.on below
  hideEmailsInCrew(socket); // covers every socket.emit to this player

  socket.on('register', async (data) => {
  try {
    // ==================== TOKEN VERIFICATION ====================
    const idToken = data?.idToken;
    if (!idToken || typeof idToken !== 'string') {
      socket.emit('auth-error', { message: 'Missing authentication token' });
      socket.disconnect(true);
      return;
    }

    let decoded;
    try {
      decoded = await admin.auth().verifyIdToken(idToken);
    } catch (err) {
      console.error('[AUTH] Token verification failed:', err.message);
      socket.emit('auth-error', { message: 'Invalid or expired token' });
      socket.disconnect(true);
      return;
    }

    const email = decoded.email;
    if (!email) {
      socket.emit('auth-error', { message: 'Token contains no email' });
      socket.disconnect(true);
      return;
    }

    // Optional but recommended: reject unverified emails
    if (decoded.email_verified === false) {
      socket.emit('auth-error', { message: 'Email not verified' });
      socket.disconnect(true);
      return;
    }

    if (isBeingDeleted(email)) {
      socket.emit('auth-error', { message: 'This account is being deleted' });
      socket.disconnect(true);
      return;
    }

    // ==================== TERMS OF USE ====================
    // Nobody gets in (or gets a character) before agreeing. The app shows the terms
    // and registers again with the version the player agreed to.
    const termsToAccept = await getTermsToAccept(db, email, data.acceptedTerms);
    if (termsToAccept) {
      socket.emit('terms-required', termsToAccept);
      return;
    }

    // ==================== DISPLAY NAME VALIDATION ====================
    let displayName = (data.displayName || 'Anonymous').trim();

    if (displayName.length > 22) {
      socket.emit('error', { message: 'Display name cannot exceed 22 characters.' });
      return;
    }
    if (displayName.length === 0) {
      displayName = 'Anonymous';
    }
    if (['.', '/', '\\'].includes(displayName[0])) {
      socket.emit('error', { message: 'Display name cannot start with ".", "/", or "\\".' });
      return;
    }

    if (!email) return;

    const docRef = db.collection('players').doc(email);
    const doc = await docRef.get();

    let playerData;

    if (doc.exists) {
      playerData = doc.data();

      if (playerData.experience === undefined) playerData.experience = 0;
      if (playerData.intelligence === undefined) playerData.intelligence = 0;
      if (playerData.skill === undefined) playerData.skill = 0;
      if (playerData.marksmanship === undefined) playerData.marksmanship = 0;
      if (playerData.stealth === undefined) playerData.stealth = 0;
      if (playerData.strength === undefined) playerData.strength = 0;
      if (playerData.physicalToll === undefined) playerData.physicalToll = 0;
      if (playerData.defense === undefined) playerData.defense = 0;
      if (playerData.bullets === undefined) playerData.bullets = 0;
      if (playerData.photoURL === undefined) playerData.photoURL = '';
      if (playerData.inventory === undefined) playerData.inventory = [];
      if (playerData.headwear === undefined) playerData.headwear = null;
      if (playerData.armor === undefined) playerData.armor = null;
      if (playerData.footwear === undefined) playerData.footwear = null;
      if (playerData.overallPower === undefined) playerData.overallPower = 0;
      if (playerData.weapon === undefined) playerData.weapon = null;
      if (playerData.lastLowLevelOp === undefined) playerData.lastLowLevelOp = 0;
      if (playerData.prisonEndTime === undefined) playerData.prisonEndTime = 0;
      if (playerData.prisonEndTime && Date.now() >= playerData.prisonEndTime) {
        playerData.prisonEndTime = 0;
      }
      if (playerData.lastMidLevelOp === undefined) playerData.lastMidLevelOp = 0;
      if (playerData.lastHighLevelOp === undefined) playerData.lastHighLevelOp = 0;
      if (playerData.sellBanEndTime === undefined) playerData.sellBanEndTime = 0;
      if (playerData.ownedBonds === undefined) playerData.ownedBonds = [];
      if (playerData.ownedProperties === undefined) playerData.ownedProperties = [];
      if (playerData.ownedUpgrades === undefined) playerData.ownedUpgrades = {};
      if (playerData.lastIncomeClaim === undefined) playerData.lastIncomeClaim = Date.now();
      if (playerData.propertyClaims === undefined) playerData.propertyClaims = [];
      if (playerData.showArmor === undefined) playerData.showArmor = true;
      if (playerData.showWeapon === undefined) playerData.showWeapon = true;
      if (playerData.hasBrokenBone === undefined) playerData.hasBrokenBone = false;
      if (playerData.bonePenaltyEndTimeLow === undefined) playerData.bonePenaltyEndTimeLow = 0;
      if (playerData.bonePenaltyEndTimeMid === undefined) playerData.bonePenaltyEndTimeMid = 0;
      if (playerData.bonePenaltyEndTimeHigh === undefined) playerData.bonePenaltyEndTimeHigh = 0;
      if (playerData.dead === undefined) playerData.dead = false;
      if (playerData.unallocatedAttributePoints === undefined) playerData.unallocatedAttributePoints = 0;
      if (playerData.activeSpecialOperation === undefined) playerData.activeSpecialOperation = null;
      if (playerData.activeSpecialOperationParty === undefined) playerData.activeSpecialOperationParty = null;
      if (playerData.usedAdForHealing === undefined) playerData.usedAdForHealing = false;
      if (playerData.pendingLootDecision === undefined) playerData.pendingLootDecision = null;
      // Re-derive the rank title from XP, so a change to RANK_THRESHOLDS
      // applies to existing players the next time they log in.
      playerData.rank = getRankTitle(playerData.experience || 0);
      playerData = updateMaxHealth(playerData);

      if (playerData.weapon) {
        playerData = recalculateOverallPower(playerData);
      }

      const wasCleaned = cleanupExpiredCrimeFreeze(playerData);
      if (wasCleaned) {
        console.log(`[CLEANUP] Removed expired crime freeze data for ${playerData.displayName || email}`);
      }
    } else {
      // A deleted account's login token still works for up to an hour. Without this
      // it would create the player again.
      if (!(await accountExists(decoded.uid))) {
        socket.emit('auth-error', { message: 'This account was deleted' });
        socket.disconnect(true);
        return;
      }

      const randomLocation = normalLocations[Math.floor(Math.random() * normalLocations.length)];

      playerData = {
        balance: 0,
        health: 100,
        maxHealth: 100,
        bullets: 0,
        lastRob: 0,
        displayName: null,
        displayNameLower: null,
        location: randomLocation,
        messages: [],
        fcmTokens: [],
        experience: 0,
        intelligence: 0,
        skill: 0,
        marksmanship: 0,
        stealth: 0,
        strength: 0,
        physicalToll: 0,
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
        usedAdForHealing: false,
        ownedUpgrades: {},
        unallocatedAttributePoints: 0,
        activeSpecialOperation: null,
        activeSpecialOperationParty: null,
        pendingLootDecision: null,
      };
      playerData.rank = getRankTitle(playerData.experience || 0);
    }

    // A name burned by death must never be written back onto this account,
    // and a taken name must not abort the whole login. Keep a living saved
    // name. Otherwise accept the requested name only if it is actually free.
    const savedName = (typeof playerData.displayName === 'string' && playerData.displayName.trim())
      ? playerData.displayName.trim()
      : null;
    const requestedName = (displayName && displayName !== 'Anonymous') ? displayName : null;

    async function isRetired(name) {
      if (!name) return false;
      const snap = await db.collection('usedNames').doc(name.toLowerCase()).get();
      return snap.exists;
    }

    async function isUsedBySomeoneElse(name) {
      if (!name) return false;
      const taken = await db.collection('players').where('displayName', '==', name).get();
      return taken.docs.some((d) => d.id !== email);
    }

    let resolvedName = null;

    if (playerData.dead === true) {
      if (savedName) removeFromOnlineList(savedName);
      resolvedName = null;
    } else if (savedName && !(await isRetired(savedName))) {
      resolvedName = savedName;
    } else {
      if (savedName) {
        console.log(`[SERVER] Cleared retired name ${savedName} for ${email}`);
        removeFromOnlineList(savedName);
      }

      const askingForRetiredName = requestedName && requestedName === savedName;
      if (!requestedName || askingForRetiredName) {
        if (askingForRetiredName) {
          console.log(`[SERVER] Attempt to reuse taken name ${requestedName} by ${email}`);
          socket.emit('error', { message: 'Name already taken forever.' });
          removeFromOnlineList(requestedName);
        }
        resolvedName = null;
      } else if (await isRetired(requestedName) || await isUsedBySomeoneElse(requestedName)) {
        console.log(`[SERVER] Attempt to reuse taken name ${requestedName} by ${email}`);
        socket.emit('error', { message: 'Name already taken forever.' });
        removeFromOnlineList(requestedName);
        resolvedName = null;
      } else {
        resolvedName = requestedName;
      }
    }

    playerData.displayName = resolvedName;
    playerData.displayNameLower = resolvedName ? resolvedName.toLowerCase() : null;

    if (doc.exists) {
      // Only what changed: the player may be doing something on another device
      const changes = changedFields(doc.data(), playerData);
      if (Object.keys(changes).length > 0) await docRef.update(changes);
    } else {
      await docRef.set(playerData);
    }
    await saveAcceptedTerms(db, email, data.acceptedTerms);

    // Give this character its secret DNA if it has none yet. Never sent to the app.
    try {
      await getDna(db, email, resolvedName);
    } catch (err) {
      console.error('[DNA] Could not save DNA on login:', err.message || err);
    }
    // For characters who already met the conditions before genes existed
    // (the app gets the changes with the rest of playerData, in init)
    Object.assign(playerData, await activateGeneIfReady(db, email, playerData));

        const nextPropertyPayouts = getNextPayouts(playerData, Date.now());
    const availableBalance = getAvailableBalance(playerData);
    const nextPropertyTaxBillAt = getNextPropertyTaxBillAt(Date.now());
    playerData.nextPropertyPayouts = nextPropertyPayouts;
    playerData.availableBalance = availableBalance;
    playerData.nextPropertyTaxBillAt = nextPropertyTaxBillAt;

    const currentPeriodPropertyIncome = hasBookkeeping(playerData)
      ? getCurrentPeriodPropertyIncome(playerData, Date.now())
      : null;
    if (currentPeriodPropertyIncome != null) {
      playerData.currentPeriodPropertyIncome = currentPeriodPropertyIncome;
    }

    // Before they can receive chat, so nothing from a blocked player gets through
    try {
      await sendBlockedPlayers(db, socket, email);
    } catch (err) {
      console.error('[CHAT] Could not load the blocked players:', err.message || err);
    }

    // ==================== Handle dead players FIRST ====================
    socket.data.email = email;
    socket.data.displayName = playerData.displayName || null;

    if (playerData.dead === true || (playerData.health ?? 100) <= 0) {
      // Force death screen and REMOVE from online list
      socket.emit('update-stats', { bunker: playerData.bunker || null }); // shown on the death screen
      socket.emit('player-died');
      if (socket.data.displayName) removeFromOnlineList(socket.data.displayName);
      console.log(`[SERVER] ${socket.data.displayName || email} reconnected while dead — forcing death screen`);
      return;  // IMPORTANT: Do NOT add them back to online list
    }
    // If this player is still in prison, add them to the memory list so prison list and rescue work
    if (playerData.prisonEndTime && Date.now() < playerData.prisonEndTime && playerData.displayName) {
      imprisonedPlayers.set(playerData.displayName, playerData.prisonEndTime);
      console.log(`[SERVER] ${playerData.displayName} reconnected while in prison - tracking restored`);
    }

    if (!socket.data.displayName) {
      console.log(`[SERVER] ${email} connected with no display name — online list unchanged`);
    } else {
      onlinePlayers.add(socket.data.displayName);
      onlineSockets.set(socket.data.displayName, socket);
      console.log(`[SERVER] ${socket.data.displayName} joined - online now: ${onlinePlayers.size}`);
    }

    io.emit('online-players', Array.from(onlinePlayers));

    // Instant bond catch-up so the player sees any overdue coupons immediately
    if (playerData.hasActiveBonds) {
      processOverdueForPlayer(db, email, onlineSockets).catch(err => {
        console.error('[BONDS] Overdue catch-up failed on register:', err);
      });
    }

    // Settle a Fight / Run decision left behind by a server restart
    try {
      await recoverGuardDecision(db, socket, email, playerData, { io, onlineSockets, removeFromOnlineList });
    } catch (err) {
      console.error('[GUARD] Connect catch-up failed:', err.message || err);
    }

    await processOverduePropertiesForPlayer(db, email, onlineSockets);

    try {
      await catchUpCourseEffectsOnConnect(db, email, onlineSockets);
    } catch (err) {
      console.error('[COURSE] Connect catch-up failed:', err.message || err);
    }

    try {
      await catchUpHospitalMaintenanceForOwner(email);
    } catch (err) {
      console.error('[HOSPITAL MAINT] Connect catch-up failed:', err);
    }

    // Taxi catch-up + inject live state into init payload
    // emitLive = false → we put everything into the single init packet
    let taxiResult = null;
    try {
      taxiResult = await taxiService.processOverdueForPlayer(
        email,
        onlineSockets,
        socket.data.displayName,
        false
      );
    } catch (err) {
      console.error('[TAXI] Overdue catch-up failed on register:', err);
    }

    const freshPlayerSnap = await docRef.get();
    const playerForInit = freshPlayerSnap.exists
      ? { ...freshPlayerSnap.data() }
      : { ...playerData };

    if (taxiResult?.runtime) {
      const rt = taxiResult.runtime;
      playerForInit.taxiFleet = rt.fleet;
      playerForInit.hiredDrivers = rt.hiredDrivers;
      playerForInit.scoutedDrivers = rt.scoutedDrivers;
      playerForInit.nextJobEventTime = rt.nextJobEventTime;

      // Critical: use the balance that includes any offline taxi earnings
      if (taxiResult.finalBalance != null) {
        playerForInit.balance = taxiResult.finalBalance;
      }
    } else {
      // Fallback: hot cache (rare error path)
      const cached = scheduler.runtimes.get(email);
      if (cached) {
        playerForInit.taxiFleet = cached.fleet;
        playerForInit.hiredDrivers = cached.hiredDrivers;
        playerForInit.scoutedDrivers = cached.scoutedDrivers;
        playerForInit.nextJobEventTime = cached.nextJobEventTime;
      }
    }

    // Optional but recommended: still notify the player if drivers left while offline
    if (taxiResult?.leftDrivers?.length > 0) {
      const names = taxiResult.leftDrivers.map(d => d.name).join(', ');
      socket.emit('fleet-result', {
        success: true,
        message: `${names} left your roster due to low job satisfaction.`,
      });
    }

    playerForInit.nextPropertyPayouts = getNextPayouts(playerForInit);
    playerForInit.availableBalance = getAvailableBalance(playerForInit);
    playerForInit.nextPropertyTaxBillAt = getNextPropertyTaxBillAt(Date.now());

    const initPeriodIncome = hasBookkeeping(playerForInit)
      ? getCurrentPeriodPropertyIncome(playerForInit, Date.now())
      : null;
    if (initPeriodIncome != null) {
      playerForInit.currentPeriodPropertyIncome = initPeriodIncome;
    }

    const preparedPlayerForInit = prepareForClient(playerForInit);
    
    socket.emit('init', {
      player: preparedPlayerForInit,
      locations: normalLocations,
      travelCosts: travelCosts,
      properties: properties,
      upgradeCosts: UPGRADE_COSTS,
      upgradeBoosts: UPGRADE_BOOSTS,
      claimIntervalMs: claimIntervalMs,
      // When the property tax reminder can arrive (single source: propertyTaxReminder.js)
      taxReminders: getTaxRemindersForClient(),
      vehicles: vehicleTemplates,
      weapons: weaponTemplates,
      hospitalCounts: hospitalCounts,
      hospitalOwnership: getAllHospitalOwnership(),
      // Rank boundaries for the app (single source: RANK_THRESHOLDS in utils.js)
      ranks: getRankTableForClient(),
      // Cash, exp and damage of each regular op (single source: OP_CASH and OP_DAMAGE in operations.js)
      opCash: getOpCashForClient(),
      // Chance of getting caught (single source: operations_prison_chance.js)
      prisonChance: getPrisonChanceForClient(),
      // Using epinephrine from the inventory (single source: use_epinephrine.js)
      epinephrineUse: EPINEPHRINE_USE,
      bpc157Use: BPC157_USE,
      reliableUseChance: RELIABLE_USE_CHANCE,   // instead, for players with reliableItemUse
      consumablePrices: CONSUMABLE_PRICES,
      // Chance, cost and cooldown of repairing armor (single source: armor_health.js)
      armorRepair: ARMOR_REPAIR
    });
    socket.emit('time', timeFormatter.format(new Date()));

    // Their Squad Leader may have died while they were offline
    try {
      await sendCommandNeeded(db, socket, email, playerForInit.squadId);
    } catch (err) {
      console.error('[SQUADS] Could not check for a fallen leader:', err.message || err);
    }

    // ==================== LOOT DECISION PENDING (on reconnect) ====================
    let activeDecision = lootDecisionWindows.get(socket.data.displayName);

    // If not in memory, try to load from Firestore (handles server restart)
    if (!activeDecision && playerData.pendingLootDecision) {
      const saved = playerData.pendingLootDecision;
      const now = Date.now();

      if (saved.expiry > now) {
        // Still valid — re-hydrate into memory
        const remainingTime = saved.expiry - now;

        const decisionData = {
          perpetrator: saved.perpetrator,
          expiry: saved.expiry,
          frozenMoney: saved.frozenMoney,
          frozenItems: saved.frozenItems
        };

        // Re-schedule the auto-return timeout with remaining time
        const timeoutId = setTimeout(async () => {
          try {
            await processLootDecision(socket.data.displayName, 'return', null, true);
          } catch (err) {
            console.error(`[LOOT] Auto-forfeit failed after restart for ${socket.data.displayName}:`, err);
          }
          lootDecisionWindows.delete(socket.data.displayName);
        }, remainingTime);

        decisionData.timeoutId = timeoutId;
        lootDecisionWindows.set(socket.data.displayName, decisionData);
        activeDecision = decisionData;

        console.log(`[LOOT] Re-hydrated pending decision for ${socket.data.displayName} after reconnect/restart`);
      } else {
        // Expired while server was down — properly clean the criminal's frozen state too
        console.log(`[LOOT] Cleaning expired decision during reconnect for ${socket.data.displayName}`);
        await cleanupExpiredLootDecision(socket.data.displayName, saved, db);
        
        const docRef = db.collection('players').doc(socket.data.email);
        await docRef.update({ pendingLootDecision: admin.firestore.FieldValue.delete() }).catch(() => {});
      }
    }

    if (activeDecision) {
      socket.emit('loot-decision-pending', {
        perpetrator: activeDecision.perpetrator,
        expiry: activeDecision.expiry,
        frozenMoney: activeDecision.frozenMoney
      });
    }
  } catch (err) {
    console.error('[AUTH] Unexpected error in register:', err);
    socket.emit('auth-error', { message: 'Authentication failed' });
    socket.disconnect(true);
  }
});

  registerRespawnHandler(socket, { db, io, normalLocations, getRankTitle });
  registerPublicPlayerHandlers(socket, db);
  socket.on('delete-account', (data) => handleDeleteAccount(accountDeletionDeps, socket, data));

  // ==================== DEVELOPER TOOLS (password protected) ====================
  // Each tool only works after this connection is unlocked with the developer
  // password (see devAccess.js).
  socket.on('dev-unlock', (data) => handleDevUnlock(socket, data));

  socket.on('add-test-exp', async (amount) => { if (!requireDevAccess(socket)) return; await handleAddTestExp(db, socket, amount) });
  socket.on('add-test-money', async (amount) => { if (!requireDevAccess(socket)) return; await handleAddTestMoney(db, socket, amount) });
  socket.on('add-test-bullets', async (amount) => { if (!requireDevAccess(socket)) return; await handleAddTestBullets(db, socket, amount) });
  socket.on('reset-martial-art', async () => { if (!requireDevAccess(socket)) return; await handleResetMartialArt(db, socket) });
  socket.on('give-test-weapon', async (data) => { if (!requireDevAccess(socket)) return; await handleGiveTestWeapon(db, socket, data) });
  socket.on('reset-special-op-cooldown', async () => { if (!requireDevAccess(socket)) return; await handleResetSpecialOpCooldown(db, socket) });

  // ==================== RESET PETER HUNGER (Developer Tool) ====================
  socket.on('reset-peter-hunger', async () => {
    if (!requireDevAccess(socket)) return;
    const peter = humans.get('Peter the Beggar');
    if (!peter) return;

    peter.hunger = 100;
    peter.lastHungerUpdate = Date.now();

    // Also save to Firestore immediately
    await db.collection('humans').doc('peter-the-beggar').update({
      hunger: 100,
      lastHungerUpdate: Date.now()
    });

    console.log('[PETER] Hunger manually reset to 100 by admin');
  });

  // ==================== PRIVATE MESSAGES, TAXI TYCOON, HOSPITAL, FITNESS, COURSES ====================
  registerTaxiHandlers(socket, { db });
  registerHospitalHandlers(socket, { db, hospitalOwnershipRef, onlineSockets, ENHANCED_STAMINA_RESEARCH, ENHANCED_CONSTITUTION_RESEARCH });
  registerFitnessHandlers(socket, { db, logTransaction, checkGene });

  // The player has seen the screen about their innate power
  socket.on('innate-power-seen', async () => {
    const email = socket.data.email;
    if (!email) return;
    try {
      await db.collection('players').doc(email).update({ innatePowerIntro: null });
    } catch (err) {
      console.error('[DNA] Could not save that the intro was seen:', err.message || err);
    }
  });
  registerSellHandlers(socket, { db, logTransaction });
  registerBunkerHandlers(socket, { db });
  registerUseEpinephrineHandler(socket, { db, io, removeFromOnlineList, checkGene });
  registerUseBpc157Handler(socket, { db, io, removeFromOnlineList, checkGene });
  // Watch an ad to take 2 hours off a sell ban (no limit per ban). This only hands
  // out an ad session; the reward is applied when Google confirms the ad (GET /admob/ssv).
  socket.on('sell-ban-ad-start', () => handleSellBanAdStart(db, socket));
  // TESTING ONLY: accepted only when ALLOW_UNVERIFIED_ADS=true.
  socket.on('sell-ban-ad-unverified-complete', (data) => handleUnverifiedSellBanAd(db, socket, data));
  // Watch an ad to remove the armor repair cooldown. Same steps as the sell ban ad.
  socket.on('armor-repair-ad-start', () => handleArmorRepairAdStart(db, socket));
  // TESTING ONLY: accepted only when ALLOW_UNVERIFIED_ADS=true.
  socket.on('armor-repair-ad-unverified-complete', (data) => handleUnverifiedArmorRepairAd(db, socket, data));
  registerDeliverJusticeHandlers(socket, { db, onlineSockets, crimeWitnessOpportunities, lootDecisionWindows, clearCrimeFreezeForPlayer, logTransaction });
  registerPrivateMessaging(io, socket, { db, admin, onlineSockets});
  registerChatSafetyHandlers(io, socket, { db }); // public chat, blocking and reporting
  registerSquadHandlers(io, socket, { db });
  registerBlackjackHandlers(io, socket, { db, locations: normalLocations });
  registerCourseHandlers(socket, { db, onlineSockets, syncPartyTeamSynergy });

  // ====================== KILL ATTEMPT ======================
  socket.on('attempt-kill', async (data) => {
    await handleKillAttempt(db, socket, data, { 
      onlineSockets, 
      onlinePlayers, 
      io,
      removeFromOnlineList
    });
  });

  // ==================== PLACE HIT (BOUNTY) ====================
  socket.on('place-hit', (data) => handlePlaceHit(db, io, socket, data));

  // ==================== EXECUTE OPERATION ====================
  socket.on('execute-operation', async (data) => {
    const email = socket.data.email;
    if (!checkOperationRateLimit(email)) {
      // Silent drop is usually fine; optional client feedback below
      // socket.emit('error', { message: 'You are sending operations too quickly. Please slow down.' });
      return;
    }

    await handleExecuteOperation(db, socket, data, { 
      io, 
      imprisonedPlayers, 
      addExperienceAndGrantPoints,
      onlinePlayers, 
      onlineSockets,
      crimeAlertCooldowns,
      crimeWitnessOpportunities,
      removeFromOnlineList
    });
  });

  // Fight or Run, after a guard catches the player during an operation
  socket.on('operation-decision', (data) => handleGuardDecision(db, socket, data, { io, onlineSockets, removeFromOnlineList }));

  // ==================== INITIATE SPECIAL OPERATION (now modular) ====================
  socket.on('initiate-special-op', async (data) => { await handleInitiateSpecialOp(db, socket, data, logTransaction); });

  socket.on('cancel-special-op', async () => {
    await handleCancelSpecialOp(db, socket, { onlineSockets });  // pass onlineSockets
  });

  socket.on('leave-special-op', () => handleLeaveSpecialOp(db, socket, { onlineSockets }));

  socket.on('assign-special-weapon', async (data) => {
    await handleAssignSpecialWeapon(db, socket, data, { onlineSockets });
  });

  socket.on('execute-special-op', async () => {
    await handleExecuteSpecialOp(db, socket, { onlineSockets, io, removeFromOnlineList });
  });

  // Watch ONE ad per cooldown to take 2 hours off it. This only hands out an ad
  // session; the reward is applied when Google confirms the ad (GET /admob/ssv).
  socket.on('special-op-ad-start', () => handleSpecialOpAdStart(db, socket));
  // TESTING ONLY: accepted only when ALLOW_UNVERIFIED_ADS=true.
  socket.on('special-op-ad-unverified-complete', (data) => handleUnverifiedSpecialOpAd(db, socket, data));

  socket.on('accept-special-op-invite', async (data) => {
    await handleAcceptSpecialOpInvite(db, socket, data, { onlineSockets });
  });

  socket.on('decline-special-op-invite', async (data) => {
    try {
      await handleDeclineSpecialOpInvite(db, socket, data);
    } catch (err) {
      console.error('[SPECIAL-OP] Decline failed:', err);
    }
  });

  socket.on('request-prison-list', () => {
    handleRequestPrisonList(io);
  });

socket.on('attempt-rescue', async (targetDisplayName) => {
  await handleAttemptRescue(db, socket, targetDisplayName, {
    io,
    onlineSockets
  });
});

  // ==================== OTHER HANDLERS ====================
  socket.on('initiate-travel', (destination) => handleInitiateTravel(db, socket, destination));
  socket.on('confirm-travel', () => handleConfirmTravel(db, socket));

  // Optional: disable the old direct travel path so it cannot be used to skip the ad
  socket.on('travel', () => { socket.emit('travel-result', { success: false, message: 'Travel now requires an ad.' });});

  socket.on('update-profile', async (data) => { await handleUpdateProfile(db, socket, data); });
  socket.on('update-visibility', async (data) => { await handleUpdateVisibility(db, socket, data); });

  // ==================== VEHICLES, ARMOR & WEAPONS====================
  socket.on('request-vehicles', () => handleRequestVehicles(socket));
  socket.on('purchase-vehicles', async (data) => {await handlePurchaseVehicles(db, socket, data);});
  socket.on('request-weapons', () => handleRequestWeapons(socket));
  socket.on('purchase-weapons', async (data) => { await handlePurchaseWeapons(db, socket, data) });
  socket.on('request-armor', () => handleRequestArmor(socket));
  socket.on('purchase-armor', (data) => handlePurchaseArmor(db, socket, data));
  socket.on('repair-armor', (data) => handleRepairArmor(db, socket, data));
  
  socket.on('equip-armor', async (data) => { // Equip armor
    const email = socket.data.email;
    const slot = data?.slot;
    const wanted = data?.item;
    if (!email || !EQUIPMENT_SLOTS.includes(slot) || typeof wanted?.name !== 'string') return;

    const docRef = db.collection('players').doc(email);
    try {
      // In a transaction, so it can't undo something saved at the same moment
      // (like being sent to prison).
      const player = await db.runTransaction(async (t) => {
        const doc = await t.get(docRef);
        if (!doc.exists) return null;

        let p = doc.data();
        p.inventory = Array.isArray(p.inventory) ? p.inventory : [];

        const index = findOwnedItem(p.inventory, slot, wanted);
        if (index === -1) {
          console.warn(`[EQUIP] ${email} tried to equip "${wanted.name.slice(0, 60)}", which they don't own or just stole`);
          return p; // nothing changes; the app gets the real stats back
        }
        const [item] = p.inventory.splice(index, 1);

        if (p[slot]) {
          p.inventory.push(p[slot]);
          p.defense -= p[slot].defense || 0;
        }

        p[slot] = item;
        p.defense += item.defense || 0;

        // Marksmanship bonus only applies to weapons
        if (slot === 'weapon') {
          p = recalculateOverallPower(p);
        }

        t.set(docRef, p);
        return p;
      });
      if (player) socket.emit('update-stats', prepareForClient(player));
    } catch (err) {
      console.error('[EQUIP] Failed:', err);
    }
  });

  socket.on('unequip-armor', async (data) => {
    const email = socket.data.email;
    const slot = data?.slot;
    if (!email || !EQUIPMENT_SLOTS.includes(slot)) return;

    const docRef = db.collection('players').doc(email);
    try {
      const player = await db.runTransaction(async (t) => {
        const doc = await t.get(docRef);
        if (!doc.exists) return null;

        const p = doc.data();
        const equipped = p[slot];
        if (equipped) {
          p.inventory.push(equipped);
          p.defense -= equipped.defense || 0;
          p[slot] = null;
          if (slot === 'weapon') {
            p.overallPower = 0;   // Remove weapon → no bonus
          }
          t.set(docRef, p);
        }
        return p;
      });
      if (player) socket.emit('update-stats', prepareForClient(player));
    } catch (err) {
      console.error('[UNEQUIP] Failed:', err);
    }
  });

  socket.on('buy-property', async (propertyName) => {await handleBuyProperty(db, socket, propertyName);});

  socket.on('buy-upgrade', async (data) => {
    const { propertyName, upgradeName } = data ?? {};
    await handleBuyUpgrade(db, socket, propertyName, upgradeName);
  });

  socket.on('pay-property-tax', async () => {
    await handlePayPropertyTax(db, socket);
  });

  socket.on('set-property-tax-reminder', async (choice) => {
    await handleSetTaxReminder(db, socket, choice);
  });

  socket.on('allocate-attribute', async (data) => {
    await handleAllocateAttribute(db, socket, data, { recalculateOverallPower, syncPartyMemberMarksmanship, onlineSockets, checkGene });
  });

  socket.on('claim-income', async () => {await handleClaimIncome(db, socket);});

  // ==================== BOND MARKET HANDLERS (with 2-minute cooldown) ====================
  socket.on('request-bond-market', async () => {await handleRequestBondMarket(db, socket);});
  socket.on('refresh-bond-market', async () => {await handleRefreshBondMarket(db, socket);});
  socket.on('buy-bond', async (bondData) => {await handleBuyBond(db, socket, bondData);});

  // ==================== ANNOUNCEMENTS ====================
  // Sends a "Mod Announcement" push to every player, so it is a developer tool too.
  socket.on('announcement', async (text) => {
    if (!requireDevAccess(socket)) return;
    if (typeof text === 'string' && text.length > 0) {
      // Save to special announcements box
      const annRef = await db.collection('announcements').add({
        text: text,
        timestamp: new Date().toISOString()
      });
      const annId = annRef.id;

      // Send to all online
      io.emit('announcement', { text: text, id: annId });

      // Send push to group
      const fcmMessage = {
        topic: 'announcements',
        notification: {
          title: 'Mod Announcement',
          body: text
        },
        android: {
          priority: 'high'  // Removed invalid "group" field; grouping is client-side
        },
        data: {
          type: 'announcement',
          text: text,
          id: annId
        }
      };

      await admin.messaging().send(fcmMessage);
      console.log('Sent announcement push');
    }
  });

  socket.on('disconnect', () => {
    if (socket.data.displayName) {
      const name = socket.data.displayName;

      const currentSocket = onlineSockets.get(name);

      // Only continue with removal if this disconnecting socket
      // is the SAME object as the one we have saved as current.
      // If it's an OLD socket (player already reconnected), we ignore it.
      if (currentSocket === socket) {
        // This is the real/current connection disconnecting → safe to remove

        // === Clean up any active loot decision for this player ===
        const decision = lootDecisionWindows.get(name);
        if (decision && decision.timeoutId) {
          clearTimeout(decision.timeoutId);
          console.log(`[LOOT] Cancelled pending loot decision timeout for ${name} (disconnected)`);
        }

        if (decision && decision.perpetrator) {
          clearCrimeFreezeForPlayer(db, decision.perpetrator).catch(err => {
            console.error(`[LOOT] Failed to unfreeze criminal ${decision.perpetrator} after ${name} disconnected:`, err);
          });
          console.log(`[LOOT] Unfroze ${decision.perpetrator} because witness ${name} disconnected during loot decision`);
        }

        lootDecisionWindows.delete(name);

        // === FIX for dangling state: Also remove the "sticky note" from the database ===
        if (socket.data.email) {
          const playerRef = db.collection('players').doc(socket.data.email);
          playerRef.update({
            pendingLootDecision: admin.firestore.FieldValue.delete()
          }).catch(() => {
            // We ignore any error
          });
        }

        if (socket.data.email) {
          taxiService.onPlayerDisconnect(socket.data.email).catch(err => {
            console.error('[TAXI] Disconnect flush failed:', err);
          });
        }

        // Now safely remove from online list
        removeFromOnlineList(name);
        crimeWitnessOpportunities.delete(name);

        console.log(`[SERVER] ${name} left - online now: ${onlinePlayers.size}`);
      } else {
        // This is an OLD socket disconnecting after the player already reconnected.
        // We do NOT remove them from the online list.
        // We still clean up loot decisions (safety), but skip the online list removal.
        console.log(`[SERVER] Old/stale disconnect ignored for ${name} (player reconnected with new socket)`);
        
        // Optional: still clean up loot decisions for safety
        const decision = lootDecisionWindows.get(name);
        if (decision && decision.timeoutId) {
          clearTimeout(decision.timeoutId);
        }
        lootDecisionWindows.delete(name);
      }
    }
  });
});

// ==================== INITIALIZE HUMANS (WITH FIRESTORE PERSISTENCE) ====================
async function initializeHumans() {
  try {
    const docId = 'peter-the-beggar';
    const doc = await db.collection('humans').doc(docId).get();

    if (doc.exists) {
      const data = doc.data();
      // Always set the name: records saved before it was stored don't have one,
      // and his routine looks him up by it.
      const peter = new Human({ ...data, name: 'Peter the Beggar' });

      peter.vicinity = [];

      // Calculate missed hunger since last save
      if (data.lastHungerUpdate) {
        const millisecondsPassed = Math.max(0, Date.now() - (data.lastHungerUpdate || 0));   
        const missedTicks = Math.floor(millisecondsPassed / 30000);
        const hungerLost = missedTicks * 1;
        peter.hunger = Math.max(0, peter.hunger - hungerLost);
      }

      peter.lastHungerUpdate = Date.now();

      humans.set(peter.name, peter);
      console.log('[HUMANS] Loaded Peter the Beggar from Firestore');

    } else {
      // First time creating Peter
      const peter = new Human({
        name: 'Peter the Beggar',
        health: 100,
        hunger: 100,
        balance: 5,
        strength: 8,
        stealth: 4,
        martialArt: 'Judo',
        weapon: null,
        drunk: false,
        vicinity: [],
        lastHungerUpdate: Date.now()
      });

      humans.set(peter.name, peter);
      await saveHumanToFirestore(peter);
      console.log('[HUMANS] Created and saved Peter the Beggar to Firestore');
    }

    setupPeterTheBeggar(humans, onlinePlayers, onlineSockets);

  } catch (err) {
    console.error('[HUMANS] Error initializing humans from Firestore:', err);
  }
}

initializeHumans();

// Periodic backup save for Peter every 5 minutes (also adds his name to older records)
setInterval(async () => {
  const peter = humans.get('Peter the Beggar');
  if (!peter) return;

  const docId = 'peter-the-beggar';

  try {
    await db.collection('humans').doc(docId).set({
      name: peter.name,
      hunger: peter.hunger,
      lastHungerUpdate: Date.now(),
      updatedAt: Date.now()
    }, { merge: true });

    console.log('[HUMANS] Periodic backup save for Peter the Beggar (partial update)');
  } catch (err) {
    console.error('[HUMANS] Failed to save Peter to Firestore:', err);
  }
}, 5 * 60 * 1000);

async function gracefulShutdown(signal) {
  console.log(`[SERVER] ${signal} received – flushing all taxi runtimes…`);
  try {
    const emails = [...scheduler.runtimes.keys()];

    await Promise.allSettled(
      emails.map(email => taxiService.onPlayerDisconnect(email))
    );

    console.log(`[TAXI] Flushed ${emails.length} runtime(s)`);
  } catch (err) {
    console.error('[TAXI] Shutdown flush error:', err);
  }
  process.exit(0);
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT',  () => gracefulShutdown('SIGINT'));

const port = process.env.PORT || 3000;
// ==================== ADMOB REWARDED AD CALLBACK (server-side verification) ====================
// Google calls this after a player finishes a rewarded ad. Set this URL as the
// server-side verification callback on the rewarded ad unit in AdMob:
//   https://<your-server>/admob/ssv
// Optional: set ADMOB_REWARDED_AD_UNIT to the ad unit's number (the part after "/")
// so callbacks for any other ad unit are ignored.
function findSocketByEmail(email) {
  for (const s of io.sockets.sockets.values()) {
    if (s.data?.email === email) return s;
  }
  return null;
}

// ==================== ACCOUNT DELETION (see accountDeletion.js) ====================
const accountDeletionDeps = { db, io, onlineSockets, removeFromOnlineList, lootDecisionWindows, crimeWitnessOpportunities };
registerAccountDeletionPage(app, accountDeletionDeps);
registerPrivacyPolicyPage(app);
registerTermsPage(app);

app.get('/admob/ssv', async (req, res) => {
  const q = req.originalUrl.indexOf('?');
  const rawQuery = q === -1 ? '' : req.originalUrl.substring(q + 1);

  try {
    const verified = await verifySsvQuery(rawQuery);
    if (!verified.valid) {
      console.warn(`[ADMOB SSV] Rejected callback: ${verified.reason}`);
      return res.sendStatus(403);
    }

    const expectedUnit = process.env.ADMOB_REWARDED_AD_UNIT;
    if (expectedUnit && verified.params.ad_unit !== expectedUnit) {
      console.warn(`[ADMOB SSV] Ignored callback for ad unit ${verified.params.ad_unit}`);
      return res.sendStatus(200);
    }

    // Route the reward by what the ad session was handed out for.
    const sessionId = verified.params.custom_data;
    const sessionDoc = sessionId ? await db.collection('adSessions').doc(sessionId).get() : null;
    const purpose = sessionDoc?.exists ? sessionDoc.data().purpose : null;
    if (purpose === SELL_BAN_AD_PURPOSE) {
      await handleVerifiedSellBanAd(db, verified.params, { findSocketByEmail });
    } else if (purpose === ARMOR_REPAIR_AD_PURPOSE) {
      await handleVerifiedArmorRepairAd(db, verified.params, { findSocketByEmail });
    } else {
      await handleVerifiedSpecialOpAd(db, verified.params, { findSocketByEmail });
    }
    res.sendStatus(200);
  } catch (err) {
    console.error('[ADMOB SSV] Callback error:', err);
    res.sendStatus(500); // Google retries on non-200
  }
});

server.listen(port, () => {
  console.log(`Server running on ${port}`);
  if (process.env.ALLOW_UNVERIFIED_ADS === 'true') {
    console.warn('⚠️⚠️⚠️ ALLOW_UNVERIFIED_ADS=true — ad rewards are NOT verified with Google. Testing only; turn this off before release!');
  }
});