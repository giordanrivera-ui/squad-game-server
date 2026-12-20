// ==================== DEVELOPER TOOLS ACCESS ====================
// The developer tools (test money, XP, bullets, resets, announcements) only
// work on a connection that has been unlocked with the developer password.
//
// The password is read from the DEV_TOOLS_PASSWORD environment variable, so
// it never appears in the code or the app. If it isn't set, the developer
// tools stay locked for everyone.
//
// Unlocking lasts for one connection: after a reconnect the app must unlock again.

const crypto = require('crypto');

const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MS = 10 * 60 * 1000; // 10 minutes after too many wrong passwords

const failedAttempts = new Map(); // email -> { count, lockedUntil }

function hash(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest();
}

function passwordMatches(attempt) {
  const expected = process.env.DEV_TOOLS_PASSWORD;
  if (!expected || typeof attempt !== 'string') return false;
  // Compare fixed-length hashes in constant time.
  return crypto.timingSafeEqual(hash(attempt), hash(expected));
}

function handleDevUnlock(socket, data) {
  const email = socket.data.email;
  const reply = (success, message) => socket.emit('dev-unlock-result', { success, message });

  if (!email) return reply(false, 'Log in first.');
  if (!process.env.DEV_TOOLS_PASSWORD) return reply(false, 'Developer tools are disabled on this server.');

  const now = Date.now();
  const record = failedAttempts.get(email);
  if (record && record.lockedUntil > now) {
    const minutes = Math.ceil((record.lockedUntil - now) / 60000);
    return reply(false, `Too many wrong passwords. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`);
  }

  if (passwordMatches(data?.password)) {
    failedAttempts.delete(email);
    socket.data.devUnlocked = true;
    console.log(`[DEV] Developer tools unlocked for ${email}`);
    return reply(true, 'Developer tools unlocked.');
  }

  const count = (record?.count || 0) + 1; // the count restarts at 0 after a lockout
  if (count >= MAX_FAILED_ATTEMPTS) {
    failedAttempts.set(email, { count: 0, lockedUntil: now + LOCKOUT_MS });
    console.warn(`[DEV] Developer tools locked for ${email} after ${MAX_FAILED_ATTEMPTS} wrong passwords`);
    return reply(false, 'Too many wrong passwords. Try again in 10 minutes.');
  }
  failedAttempts.set(email, { count, lockedUntil: 0 });
  return reply(false, 'Wrong password.');
}

// Returns true if this connection may use the developer tools. Otherwise tells
// the app and returns false.
function requireDevAccess(socket) {
  if (socket.data.devUnlocked === true && process.env.DEV_TOOLS_PASSWORD) return true;
  socket.emit('dev-access-denied', { message: 'Developer tools are locked.' });
  console.warn(`[DEV] Blocked developer tool use by ${socket.data.email || 'unknown'}`);
  return false;
}

module.exports = { handleDevUnlock, requireDevAccess };
