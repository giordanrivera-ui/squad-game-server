// ==================== PROPERTY TAX REMINDER ====================
// Sends players one phone notification a week about their property tax, at the
// moment they chose on the Properties screen. It goes to everyone who gets a
// bill that week, whether they are online or not.

const admin = require('firebase-admin');
const { redisClient } = require('../redis');
const { CLAIM_INTERVAL_MS } = require('./constants');
const { isDead } = require('./PropertyService');
const {
  activeFreezeAt,
  billFromIncome,
  graceDeadline,
  incomeForWeek,
  nextWeekStart,
  weekId,
  weekStartContaining
} = require('./PropertyTaxCalculator');

const HOUR_MS = 60 * 60 * 1000;

// What players can choose. offsetMs is counted from the bill (Sunday 7:00am
// London time). The app gets this list on login and shows the labels.
const TAX_REMINDERS = [
  {
    id: '12h',
    label: '12 hours before the bill',
    offsetMs: -12 * HOUR_MS,
    title: 'Property tax due soon',
    body: 'Your property tax bill arrives in 12 hours. Pay it by 3pm on Sunday (London time) or your properties will stop earning.'
  },
  {
    id: '2h',
    label: '2 hours before the bill',
    offsetMs: -2 * HOUR_MS,
    title: 'Property tax due soon',
    body: 'Your property tax bill arrives in 2 hours. Pay it by 3pm (London time) or your properties will stop earning.'
  },
  {
    id: 'ready',
    label: 'When the bill is ready',
    offsetMs: 0,
    title: 'Property tax bill ready',
    body: 'Your property tax bill is ready. Pay it by 3pm (London time) or your properties will stop earning.'
  },
  {
    id: 'deadline',
    label: '2 hours before the deadline, if unpaid',
    offsetMs: 6 * HOUR_MS,
    title: 'Property tax not paid yet',
    body: 'You have 2 hours left to pay your property tax. After that, your properties will stop earning.'
  }
];
const DEFAULT_REMINDER = '2h';
const REMINDER_OFF = 'off';

const MAX_LATE_MS = 30 * 60 * 1000;   // server was down at the time: later than this, skip the week
const RETRY_DELAY_MS = 60 * 1000;
const MAX_TOKENS_PER_SEND = 500;      // Firebase's limit

const timers = new Map();             // reminder id -> timeout

// For the app: the choices, without the notification texts.
function getTaxRemindersForClient() {
  return {
    default: DEFAULT_REMINDER,
    choices: [
      ...TAX_REMINDERS.map(({ id, label, offsetMs }) => ({ id, label, offsetMs })),
      { id: REMINDER_OFF, label: 'Off' }
    ]
  };
}

// Does the player get the bill of `billAt`, and is it still unpaid? Works both
// before and after that bill was written. Players whose properties are already
// frozen are left out: the app already tells them to pay.
function needsReminder(player, billAt, now) {
  if (isDead(player) || activeFreezeAt(player, now)) return false;
  const owned = Array.isArray(player.ownedProperties) ? player.ownedProperties : [];
  if (owned.length === 0) return false;

  const weekStart = weekStartContaining(billAt - 1);
  if ((player.propertyTaxLastProcessedWeek || '') >= weekId(weekStart)) {
    return (player.propertyTaxUnpaidBill || 0) > 0;
  }

  if (billFromIncome(incomeForWeek(player.propertyIncomeTicks || [], weekStart, null)) > 0) return true;
  // Nothing earned that week yet, but a first payout is still due before the bill
  return (player.propertyClaims || []).some(
    c => owned.includes(c.name) && c.lastClaim + CLAIM_INTERVAL_MS < billAt
  );
}

async function sendReminders(db, reminder, billAt) {
  const now = Date.now();
  const tokens = new Set();
  const owners = db.collection('players').where('hasActiveProperties', '==', true).stream();
  for await (const doc of owners) {
    const player = doc.data();
    if ((player.propertyTaxReminder || DEFAULT_REMINDER) !== reminder.id) continue;
    if (needsReminder(player, billAt, now)) {
      (player.fcmTokens || []).forEach(token => tokens.add(token));
    }
  }

  // Once per week, also when the server restarts or two copies run during an update
  const firstTime = await redisClient.set(
    `property-tax-reminder:${reminder.id}:${weekId(billAt)}`, '1', { NX: true, EX: 24 * 60 * 60 }
  );
  if (!firstTime) return;

  // A phone that is off gets it later, but not when it is no longer true
  const usefulUntil = reminder.offsetMs < 0 ? billAt : graceDeadline(billAt);
  const all = [...tokens];
  let sent = 0;
  for (let i = 0; i < all.length; i += MAX_TOKENS_PER_SEND) {
    try {
      const result = await admin.messaging().sendEachForMulticast({
        notification: { title: reminder.title, body: reminder.body },
        android: { priority: 'high', ttl: usefulUntil - now },
        data: { type: 'property_tax' },
        tokens: all.slice(i, i + MAX_TOKENS_PER_SEND)
      });
      sent += result.successCount;
    } catch (err) {
      console.error('[PROPERTY TAX] Some reminders failed:', err.message || err);
    }
  }
  console.log(`[PROPERTY TAX] Reminder "${reminder.id}" sent to ${sent} of ${all.length} phone(s)`);
}

function scheduleReminder(db, reminder, billAt, delay = billAt + reminder.offsetMs - Date.now()) {
  clearTimeout(timers.get(reminder.id));
  timers.set(reminder.id, setTimeout(() => remind(db, reminder, billAt), Math.max(0, delay)));
}

async function remind(db, reminder, billAt) {
  const late = Date.now() - (billAt + reminder.offsetMs);
  if (late < 0) return scheduleReminder(db, reminder, billAt); // the timer ran slightly early

  if (late <= MAX_LATE_MS) {
    try {
      await sendReminders(db, reminder, billAt);
    } catch (err) {
      console.error('[PROPERTY TAX] Reminder failed, retrying soon:', err.message || err);
      return scheduleReminder(db, reminder, billAt, RETRY_DELAY_MS);
    }
  }
  scheduleReminder(db, reminder, nextWeekStart(billAt));
}

// Call once when the server starts. Begins with the latest bill, because its
// deadline reminder may still have to go out; anything too late is skipped.
function startPropertyTaxReminders(db) {
  const latestBill = weekStartContaining(Date.now());
  for (const reminder of TAX_REMINDERS) scheduleReminder(db, reminder, latestBill);
}

async function handleSetTaxReminder(db, socket, choice) {
  const email = socket.data.email;
  if (!email) return;
  if (choice !== REMINDER_OFF && !TAX_REMINDERS.some(r => r.id === choice)) return;

  try {
    await db.collection('players').doc(email).update({ propertyTaxReminder: choice });
    socket.emit('update-stats', { propertyTaxReminder: choice });
  } catch (err) {
    console.error('[PROPERTY TAX] Could not save the reminder choice:', err.message || err);
    socket.emit('error', { message: 'Could not save your reminder. Try again.' });
  }
}

module.exports = { startPropertyTaxReminders, getTaxRemindersForClient, handleSetTaxReminder };
