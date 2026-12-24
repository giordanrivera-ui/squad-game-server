const { prepareForClient } = require('./utils');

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
  const doc = await docRef.get();
  if (!doc.exists) return;

  let p = doc.data();
  if ((p.unallocatedAttributePoints || 0) <= 0) return;

  const oldMarksmanship = p.marksmanship || 0;
  const oldPower = p.overallPower || 0;

  p[attribute] = (p[attribute] || 0) + 1;
  p.unallocatedAttributePoints = (p.unallocatedAttributePoints || 0) - 1;

  // Recalculate personal power if they have a weapon and just gained marksmanship
  if (attribute === 'marksmanship' && p.weapon?.power != null) {
    p = recalculateOverallPower(p);
    console.log(`[ATTRIBUTES] Marksmanship ${oldMarksmanship} → ${p.marksmanship} | Personal Power ${oldPower} → ${p.overallPower} for ${email}`);
  }

  // Keep special-op party marksmanship in sync even if the player has no personal weapon
  if (attribute === 'marksmanship' && p.activeSpecialOperationParty) {
    await syncPartyMemberMarksmanship(db, email, p.marksmanship, { onlineSockets });
  }

  await docRef.set(p);
  socket.emit('update-stats', prepareForClient(p));
  console.log(`[ATTRIBUTES] Allocated ${attribute} for ${email}`);
  await checkGene(socket, email, p);
}

module.exports = { handleAllocateAttribute };