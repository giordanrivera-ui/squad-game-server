const { getAvailableBalance, cleanupExpiredCrimeFreeze, changedFields, prepareForClient } = require('./utils');


function getTrainingDescription(type) {
  switch (type) {
    case 'calisthenics':
      return 'Calisthenics Training';
    case 'olympic_weightlifting':
      return 'Olympic Weightlifting Session';
    case 'parkour':
      return 'Parkour Training';
    case 'gymnastics':
      return 'Gymnastics Training';
    default:
      return 'Fitness Training';
  }
}

// Max health by strength (highest tier reached wins).
const BASE_MAX_HEALTH = 100;
const MAX_HEALTH_BY_STRENGTH = [
  { minStrength: 30, maxHealth: 115 }, // +10 on top of the 10-strength tier
  { minStrength: 10, maxHealth: 105 }, // +5
];

function updateMaxHealth(player) {
  const strength = player.strength || 0;
  const previousMax = player.maxHealth || BASE_MAX_HEALTH;

  const tier = MAX_HEALTH_BY_STRENGTH.find(t => strength >= t.minStrength);
  player.maxHealth = (tier ? tier.maxHealth : BASE_MAX_HEALTH)
    + (player.innateMaxHealth || 0) // from an active gene (dna.js)
    + (player.maxHealthBoost || 0); // temporary, from BPC-157 (use_bpc157.js)

  // Top up current health when max health increases
  if (player.maxHealth > previousMax) {
    const healthGain = player.maxHealth - previousMax;
    player.health = Math.min(player.maxHealth, (player.health || 0) + healthGain);
  }

  return player;
}

const trainingCooldowns = new Map(); // email → last allowed training timestamp
const TRAINING_COOLDOWN_MS = 2000;

// What each training raises, and by how much
const TRAINING_TYPES = {
  calisthenics: { stat: 'strength', amount: 1 },
  olympic_weightlifting: { stat: 'strength', amount: 2 },
  parkour: { stat: 'stealth', amount: 1 },
  gymnastics: { stat: 'stealth', amount: 2 },
};

function registerFitnessHandlers(socket, { db, logTransaction, checkGene }) {
  socket.on('perform-training', async (data) => {
    const email = socket.data.email;
    if (!email || !data?.type) return;

    // Rate limit: 1 training every 2 seconds
    const now = Date.now();
    const last = trainingCooldowns.get(email) || 0;
    if (now - last < TRAINING_COOLDOWN_MS) {
      socket.emit('training-result', {
        success: false,
        message: 'You need a short rest between training sessions.'
      });
      return;
    }
    trainingCooldowns.set(email, now);

    const training = TRAINING_TYPES[data.type];
    if (!training) return;
    const { stat, amount } = training;

    const docRef = db.collection('players').doc(email);
    // One transaction, saving only what training changes, so it can't undo something
    // the player does at the same moment (like moving a vehicle).
    const result = await db.runTransaction(async (t) => {
      const doc = await t.get(docRef);
      if (!doc.exists) return null;

      let p = doc.data();
      const currentToll = p.physicalToll || 0;

      // The physical toll goes up by the same amount as the stat, one step at a time
      let totalCost = 0;
      for (let i = 0; i < amount; i++) {
        totalCost += Math.round(10 * Math.pow(1.17, currentToll + i));
      }

      // Clean up any expired frozen money first (same as weapons/armor do)
      cleanupExpiredCrimeFreeze(p);

      // Check REAL available money (after subtracting any frozen crime money)
      if (getAvailableBalance(p) < totalCost) return { totalCost, refused: true };

      p.balance = (p.balance || 0) - totalCost;
      p.physicalToll = currentToll + amount;
      p[stat] = (p[stat] || 0) + amount;
      p = updateMaxHealth(p);

      t.update(docRef, changedFields(doc.data(), p));
      return { totalCost, p };
    });
    if (!result) return;

    const { p, totalCost } = result;
    if (result.refused) {
      socket.emit('training-result', {
        success: false,
        message: `Not enough money. This training costs $${totalCost}. (Some funds may be temporarily frozen)`
      });
      return;
    }

    // logTransaction needs the balance from before the training
    await logTransaction(socket, -totalCost, getTrainingDescription(data.type), { ...p, balance: p.balance + totalCost }, docRef);

    const statIncreased = stat === 'strength' ? 'Strength' : 'Stealth';
    socket.emit('update-stats', prepareForClient(p));

    socket.emit('training-result', {
      success: true,
      message: `+${amount} ${statIncreased}! (Cost: $${totalCost})`,
      stat: statIncreased.toLowerCase(),
      amount,
      cost: totalCost
    });

    await checkGene(socket, email, p);
  });

  socket.on('select-martial-art', async (data) => {
    const email = socket.data.email;
    if (!email || !data?.martialArt) return;

    const docRef = db.collection('players').doc(email);
    await docRef.update({ martialArt: data.martialArt });

    const updatedDoc = await docRef.get();
    const updatedData = updatedDoc.data();
    socket.emit('update-stats', prepareForClient(updatedData));
  });
}

module.exports = {
  registerFitnessHandlers,
  updateMaxHealth,
  getTrainingDescription
};