// dna.js
// Every character has one of these DNA sequences, picked at random (all equally
// likely). It stays the same until the character dies and a new one is made.
//
// DNA is SECRET: only the server may know it. It is kept in its own collection,
// characterDna/<email>, and never on the player document, because the app reads
// player documents directly and receives their fields in `init` and `update-stats`.
// Never send it to the app. The same goes for the gene, which gives the DNA away.

// The gene each DNA sequence carries. A gene is not active until the character
// meets its conditions below, and then gives the rewards below.
const GENE_BY_DNA = {
  TCGACCTG: 'Polymath',
  AAGACATG: 'Superhuman',
  TGTGGACC: 'Intuitive',
  GTAACATG: 'Undying',
};
const DNA_SEQUENCES = Object.keys(GENE_BY_DNA);

// What a character needs, at the same time, to activate each gene (at least this
// much of every stat). A gene that isn't listed can't be activated yet.
//   bpc157Uses, epinephrineUses: successful uses on themselves from the inventory,
//   counted in use_consumable.js. Hospital treatments don't count.
const GENE_CONDITIONS = {
  Polymath: { skill: 12, intelligence: 12, marksmanship: 12, strength: 30, stealth: 30 },
  Superhuman: { strength: 52, bpc157Uses: 15, epinephrineUses: 15 },
};

// What a character gets, once, when their gene becomes active.
//   maxHealth:        permanent, and current health rises with it
//   crewLeaderBonus:  gives the special ops they lead CREW_LEADER_BONUS
//   reliableItemUse:  epinephrine and BPC-157 they use on themselves work with
//                     RELIABLE_USE_CHANCE, whatever the quality
const GENE_REWARDS = {
  Polymath: { attributePoints: 3, strength: 3, stealth: 3, crewLeaderBonus: true },
  Superhuman: { maxHealth: 25, strength: 8, reliableItemUse: true },
};

// Extra overall power (0-1) for the crew of a leader with crewLeaderBonus. It is
// multiplied with Team Synergy (see calculatePartyOverallPower).
const CREW_LEADER_BONUS = 0.08;

// Chance (0-1) for characters with reliableItemUse (see use_consumable.js).
const RELIABLE_USE_CHANCE = 0.90;

function meetsGeneConditions(gene, player) {
  const conditions = GENE_CONDITIONS[gene];
  return !!conditions
    && Object.entries(conditions).every(([stat, needed]) => (Number(player[stat]) || 0) >= needed);
}

function randomDna() {
  return DNA_SEQUENCES[Math.floor(Math.random() * DNA_SEQUENCES.length)];
}

// The DNA of this player's current character. A character without DNA (a new
// one, or one from before DNA existed) gets it here. Display names are never
// reused, so a different name on the saved DNA means it was an earlier character's.
async function getDna(db, email, displayName) {
  if (!email || !displayName) return null;
  const ref = db.collection('characterDna').doc(email);
  return db.runTransaction(async (t) => {
    const doc = await t.get(ref);
    const saved = doc.exists ? doc.data() : null;
    if (saved && saved.displayName === displayName && saved.dna) return saved.dna;
    const dna = randomDna();
    t.set(ref, { displayName, dna });
    return dna;
  });
}

// The gene of this player's current character, e.g. 'Polymath'. The gene isn't
// saved: it always follows from the DNA. null if there is no character.
async function getGene(db, email, displayName) {
  return GENE_BY_DNA[await getDna(db, email, displayName)] ?? null;
}

// Activates this character's gene once its conditions are met, and gives its rewards.
// Call it after any of those stats go up. Returns the player fields it changed, or
// null. Never throws.
//
// It stays active until the character dies: geneActive is saved with the DNA, so a new
// character starts over. innatePower marks that the rewards were given. It is saved in
// the same write as the rewards, so if another save that was already on its way
// overwrites them, the mark is gone too and the next check gives them again.
// innatePowerIntro is what the app's unlock screen shows. It is cleared once seen.
async function activateGeneIfReady(db, email, player) {
  if (!email || !player?.displayName || player.dead || player.innatePower) return null;
  // Most characters meet no gene's conditions: skip the database for them
  if (!Object.keys(GENE_CONDITIONS).some(gene => meetsGeneConditions(gene, player))) return null;

  try {
    await getDna(db, email, player.displayName);   // makes sure this character has DNA
    const dnaRef = db.collection('characterDna').doc(email);
    const playerRef = db.collection('players').doc(email);
    return await db.runTransaction(async (t) => {
      const saved = (await t.get(dnaRef)).data();
      const p = (await t.get(playerRef)).data();
      if (!p || p.dead || p.innatePower) return null;
      if (saved?.displayName !== p.displayName) return null;
      const gene = GENE_BY_DNA[saved.dna];
      if (!saved.geneActive && !meetsGeneConditions(gene, p)) return null;

      const reward = GENE_REWARDS[gene];
      const changes = {
        innatePower: true,
        innatePowerIntro: {
          attributePoints: reward.attributePoints || 0,
          maxHealth: reward.maxHealth || 0,
          strength: reward.strength || 0,
          stealth: reward.stealth || 0,
          crewPowerPercent: reward.crewLeaderBonus ? Math.round(CREW_LEADER_BONUS * 100) : 0,
          itemUsePercent: reward.reliableItemUse ? Math.round(RELIABLE_USE_CHANCE * 100) : 0,
        },
      };
      const add = (field, amount, from = 0) => {
        if (amount) changes[field] = (Number(p[field]) || from) + amount;
      };
      add('unallocatedAttributePoints', reward.attributePoints);
      // Not training, so the price of the next training stays the same
      add('strength', reward.strength);
      add('stealth', reward.stealth);
      if (reward.maxHealth) {
        changes.innateMaxHealth = reward.maxHealth;   // counted by updateMaxHealth (fitness.js)
        add('maxHealth', reward.maxHealth, 100);
        changes.health = (p.health ?? 100) + reward.maxHealth;
      }
      if (reward.crewLeaderBonus) changes.crewLeaderBonus = true;
      if (reward.reliableItemUse) changes.reliableItemUse = true;
      t.update(playerRef, changes);
      if (!saved.geneActive) t.set(dnaRef, { ...saved, geneActive: true, geneActivatedAt: Date.now() });
      return changes;
    });
  } catch (err) {
    // Tried again on the next login or stat increase
    console.error('[DNA] Could not activate gene:', err.message || err);
    return null;
  }
}

module.exports = { DNA_SEQUENCES, GENE_BY_DNA, getDna, getGene, activateGeneIfReady, CREW_LEADER_BONUS, RELIABLE_USE_CHANCE };
