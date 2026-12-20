const admin = require('firebase-admin');
const { logTransaction, getRankTitle, addExperienceAndGrantPoints, prepareForClient } = require('./utils');
const { weaponTemplates } = require('./weapons');

// ==================== TEST HANDLERS ====================

async function handleAddTestExp(db, socket, amount) {
  const email = socket.data.email;
  if (!email || typeof amount !== 'number') return;

  const docRef = db.collection('players').doc(email);
  const doc = await docRef.get();
  if (!doc.exists) return;

  let p = doc.data();
  p = await addExperienceAndGrantPoints(docRef, p, amount);

  await docRef.set(p);
  socket.emit('update-stats', prepareForClient(p));
}

async function handleAddTestMoney(db, socket, amount) {
  const email = socket.data.email;
  if (!email || typeof amount !== 'number') return;

  const docRef = db.collection('players').doc(email);
  const doc = await docRef.get();
  if (!doc.exists) return;

  let p = doc.data();

  await logTransaction(socket, amount, 'Test Money Added', p, docRef);

  p.balance = (p.balance || 0) + amount;

  await docRef.set(p);
  socket.emit('update-stats', prepareForClient(p));
}

async function handleAddTestBullets(db, socket, amount) {
  const email = socket.data.email;
  if (!email || typeof amount !== 'number') {
    console.log(`[SERVER ERROR] Invalid add-test-bullets: email=${email}, amount=${amount}`);
    return;
  }

  console.log(`[SERVER] Processing add-test-bullets for ${email}, adding ${amount}`);

  const docRef = db.collection('players').doc(email);
  const doc = await docRef.get();
  if (!doc.exists) {
    console.log(`[SERVER ERROR] No player doc for ${email}`);
    return;
  }

  let p = doc.data();
  const oldBullets = p.bullets || 0;
  p.bullets = oldBullets + amount;
  console.log(`[SERVER] Updated bullets for ${email}: ${oldBullets} -> ${p.bullets}`);

  try {
    await docRef.set(p);
    socket.emit('update-stats', prepareForClient(p));
    console.log(`[SERVER] Sent update-stats to ${email}`);
  } catch (error) {
    console.log(`[SERVER ERROR] Failed to save/update for ${email}: ${error}`);
  }
}

async function handleResetMartialArt(db, socket) {
  const email = socket.data.email;
  if (!email) return;

  const docRef = db.collection('players').doc(email);
  const doc = await docRef.get();
  if (!doc.exists) return;

  let p = doc.data();
  p.martialArt = null;           // Clear the martial art

  await docRef.set(p);
  socket.emit('update-stats', prepareForClient(p));

  console.log(`[TEST] Martial art reset for ${email}`);
}



// Puts a weapon from the master list into the player's inventory, the same
// way a weapon stolen in an operation is added.
async function handleGiveTestWeapon(db, socket, data) {
  const email = socket.data.email;
  const name = data?.name;
  if (!email || typeof name !== 'string') return;

  const template = weaponTemplates.find(w => w.name === name);
  if (!template) {
    socket.emit('test-weapon-result', { success: false, message: `Unknown weapon: ${name}` });
    return;
  }

  const docRef = db.collection('players').doc(email);
  const doc = await docRef.get();
  if (!doc.exists) return;

  const p = doc.data();
  p.inventory = p.inventory || [];
  p.inventory.push({ ...template, value: template.cost || 0 });

  await docRef.set(p);
  socket.emit('update-stats', prepareForClient(p));
  socket.emit('test-weapon-result', { success: true, message: `Test: ${template.name} added to inventory` });

  console.log(`[TEST] Gave ${template.name} to ${email}`);
}

// Ends the player's special op cooldown and lets them watch the cooldown ad again.
async function handleResetSpecialOpCooldown(db, socket) {
  const email = socket.data.email;
  if (!email) return;

  const docRef = db.collection('players').doc(email);
  const doc = await docRef.get();
  if (!doc.exists) return;

  const p = doc.data();
  p.specialOpCooldownUntil = 0;
  p.specialOpCooldownAdUsed = false;

  await docRef.set(p);
  socket.emit('update-stats', prepareForClient(p));

  console.log(`[TEST] Special op cooldown reset for ${email}`);
}

module.exports = {
  handleResetSpecialOpCooldown,
  handleGiveTestWeapon,
  handleAddTestExp,
  handleAddTestMoney,
  handleAddTestBullets,
  handleResetMartialArt,
};
