const { prepareForClient, changedFields } = require('./utils');

/**
 * Handles allocating one unallocated attribute point.
 * Dependencies are passed in so the file stays free of globals.
 */
async function handleAllocateAttribute(db, socket, data, {
  recalculateOverallPower,
  syncPartyMemberMarksmanship,
  onlineSockets,
  checkGene
}) {
  const email = socket.data.email;
  const attribute = data?.attribute;

  if (!email || !['intelligence', 'skill', 'marksmanship'].includes(attribute)) return;

  const docRef = db.collection('players').doc(email);
  const p = await db.runTransaction(async (t) => {
    const doc = await t.get(docRef);
    if (!doc.exists) return null;

    let fresh = doc.data();
    if ((fresh.unallocatedAttributePoints || 0) <= 0) return null;

    fresh[attribute] = (fresh[attribute] || 0) + 1;
    fresh.unallocatedAttributePoints -= 1;

    // Recalculate personal power if they have a weapon and just gained marksmanship
    if (attribute === 'marksmanship' && fresh.weapon?.power != null) {
      fresh = recalculateOverallPower(fresh);
    }

    t.update(docRef, changedFields(doc.data(), fresh));
    return fresh;
  });
  if (!p) return;

  // Keep special-op party marksmanship in sync even if the player has no personal weapon
  if (attribute === 'marksmanship' && p.activeSpecialOperationParty) {
    await syncPartyMemberMarksmanship(db, email, p.marksmanship, { onlineSockets });
  }

  socket.emit('update-stats', prepareForClient(p));
  console.log(`[ATTRIBUTES] Allocated ${attribute} for ${email}`);
  await checkGene(socket, email, p);
}

module.exports = { handleAllocateAttribute };