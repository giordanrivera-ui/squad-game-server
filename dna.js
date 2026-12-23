// dna.js
// Every character has one of these DNA sequences, picked at random (all equally
// likely). It stays the same until the character dies and a new one is made.
//
// DNA is SECRET: only the server may know it. It is kept in its own collection,
// characterDna/<email>, and never on the player document, because the app reads
// player documents directly and receives their fields in `init` and `update-stats`.
// Never send it to the app.
const DNA_SEQUENCES = ['TCGACCTG', 'AAGACATG', 'TGTGGACC', 'GTAACATG'];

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

module.exports = { DNA_SEQUENCES, getDna };
