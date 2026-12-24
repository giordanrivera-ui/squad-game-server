const { getAvailableBalance, cleanupExpiredCrimeFreeze, prepareForClient } = require('./utils');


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

    const docRef = db.collection('players').doc(email);
    const doc = await docRef.get();
    if (!doc.exists) return;

    let p = doc.data();
    const currentToll = p.physicalToll || 0;

    let tollIncrease = 1;
    if (data.type === 'olympic_weightlifting' || data.type === 'gymnastics') {
      tollIncrease = 2;
    }

    // Calculate total cost
    let totalCost = 0;
    let tempToll = currentToll;

    for (let i = 0; i < tollIncrease; i++) {
      const cost = Math.round(10 * Math.pow(1.17, tempToll));
      totalCost += cost;
      tempToll += 1;
    }

    // Clean up any expired frozen money first (same as weapons/armor do)
    const wasCleaned = cleanupExpiredCrimeFreeze(p);
    if (wasCleaned) {
      await docRef.set(p);
    }

    // Check REAL available money (after subtracting any frozen crime money)
    const availableBalance = getAvailableBalance(p);
    if (availableBalance < totalCost) {
      socket.emit('training-result', {
        success: false,
        message: `Not enough money. This training costs $${totalCost}. (Some funds may be temporarily frozen)`
      });
      return;
    }

    // Log transaction
    const description = getTrainingDescription(data.type);
    await logTransaction(socket, -totalCost, description, p, docRef);

    // Update local balance
    p.balance = (p.balance || 0) - totalCost;

    // Increase physical toll
    p.physicalToll = currentToll + tollIncrease;

    // Apply stat increase
    let statIncreased = '';
    let amount = 0;

    switch (data.type) {
      case 'calisthenics':
        p.strength = (p.strength || 0) + 1;
        statIncreased = 'Strength';
        amount = 1;
        break;
      case 'olympic_weightlifting':
        p.strength = (p.strength || 0) + 2;
        statIncreased = 'Strength';
        amount = 2;
        break;
      case 'parkour':
        p.stealth = (p.stealth || 0) + 1;
        statIncreased = 'Stealth';
        amount = 1;
        break;
      case 'gymnastics':
        p.stealth = (p.stealth || 0) + 2;
        statIncreased = 'Stealth';
        amount = 2;
        break;
      default:
        return;
    }

    // Update max health
    p = updateMaxHealth(p);

    await docRef.set(p);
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