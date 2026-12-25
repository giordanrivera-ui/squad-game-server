const { prepareForClient } = require('./utils');

async function handleUpdateProfile(db, socket, data) {
  const email = socket.data.email;
  if (!email || typeof data?.photoURL !== 'string') return;

  const docRef = db.collection('players').doc(email);
  const doc = await docRef.get();
  if (!doc.exists) return;

  let p = doc.data();
  p.photoURL = data.photoURL;

  await docRef.update({ photoURL: p.photoURL });
  socket.emit('update-stats', prepareForClient(p));
}

async function handleUpdateVisibility(db, socket, data) {
  const email = socket.data.email;
  if (!email || typeof data?.showArmor !== 'boolean' || typeof data?.showWeapon !== 'boolean') return;

  const docRef = db.collection('players').doc(email);
  const doc = await docRef.get();
  if (!doc.exists) return;

  let p = doc.data();
  p.showArmor = data.showArmor;
  p.showWeapon = data.showWeapon;

  await docRef.update({ showArmor: p.showArmor, showWeapon: p.showWeapon });
  socket.emit('update-stats', prepareForClient(p));
}

module.exports = {
  handleUpdateProfile,
  handleUpdateVisibility
};