/**
 * PropertyTaxCalculator.js
 *
 * Pure rules for the Property Tax feature.
 * No Firestore, no sockets, no side effects.
 *
 * Week processing is split into single-purpose helpers so each rule
 * can be understood and changed independently.
 */

const { DateTime } = require('luxon');

const TAX_RATE = 0.12;
const ZONE = 'Europe/London';

const FEATURE_LAUNCH_TS = DateTime.fromObject(
  { year: 2026, month: 12, day: 6, hour: 7, minute: 0, second: 0, millisecond: 0 },
  { zone: ZONE }
).toMillis();

function toLondon(ts) {
  return DateTime.fromMillis(ts, { zone: ZONE });
}

function weekStartContaining(ts) {
  const dt = toLondon(ts);
  let sun = dt.set({ weekday: 7, hour: 7, minute: 0, second: 0, millisecond: 0 });
  if (sun > dt) sun = sun.minus({ weeks: 1 });
  return sun.toMillis();
}

function nextWeekStart(weekStart) {
  return toLondon(weekStart).plus({ weeks: 1 }).toMillis();
}

function getCurrentPeriodPropertyIncome(player, now = Date.now()) {
  if (!player) return 0;
  const ticks = Array.isArray(player.propertyIncomeTicks) ? player.propertyIncomeTicks : [];
  const periodStart = weekStartContaining(now);
  const periodEnd = nextWeekStart(periodStart);

  return ticks
    .filter(t =>
      t &&
      typeof t.endTime === 'number' &&
      t.endTime >= periodStart &&
      t.endTime < periodEnd
    )
    .reduce((sum, t) => sum + (t.amount || 0), 0);
}

function graceDeadline(weekStart) {
  return toLondon(weekStart).set({ hour: 15, minute: 0, second: 0, millisecond: 0 }).toMillis();
}

function weekId(weekStart) {
  return toLondon(weekStart).toISODate();
}

function billFromIncome(income) {
  if (!Number.isFinite(income) || income <= 0) return 0;
  return Math.floor(income * TAX_RATE);
}

function rateRawAt(rateHistory, currentRateRaw, at) {
  if (!Array.isArray(rateHistory) || rateHistory.length === 0) {
    return currentRateRaw;
  }
  let chosen = rateHistory[0].rateRaw;
  for (const entry of rateHistory) {
    if (entry.at <= at) chosen = entry.rateRaw;
    else break;
  }
  return chosen;
}

function reconstructTicks(claim, player, capTime, estateIncomeFn, intervalMs) {
  const ticks = [];
  if (!claim || typeof claim.lastClaim !== 'number' || intervalMs <= 0) return ticks;

  const history = claim.rateHistory || [];
  const fallbackRaw = typeof claim.rateRaw === 'number' ? claim.rateRaw : 0;
  let cursor = Math.max(claim.lastClaim, FEATURE_LAUNCH_TS);

  while (cursor + intervalMs <= capTime) {
    const end = cursor + intervalMs;
    const raw = rateRawAt(history, fallbackRaw, end - 1);
    const amount = estateIncomeFn(raw, player, end - 1);
    if (amount > 0) {
      ticks.push({ endTime: end, amount, property: claim.name, rateRaw: raw });
    }
    cursor = end;
  }
  return ticks;
}

/**
 * When an unpaid bill freezes the player's properties: 3:00pm on the Sunday
 * the bill was written. Null when nothing is owed or they are already frozen.
 * The bill is normally written hours before this, so it has to be checked
 * again later and not only while the bill is being made.
 */
function unpaidBillDeadline(player) {
  if (!player || player.propertyTaxFreezeAt) return null;
  if (!((player.propertyTaxUnpaidBill || 0) > 0) || !player.propertyTaxLastProcessedWeek) return null;
  const billedWeek = DateTime.fromISO(player.propertyTaxLastProcessedWeek, { zone: ZONE })
    .set({ hour: 7, minute: 0, second: 0, millisecond: 0 })
    .toMillis();
  return graceDeadline(nextWeekStart(billedWeek));
}

/** The moment the player's properties froze, or null if they are not frozen at `now`. */
function activeFreezeAt(player, now = Date.now()) {
  const freezeAt = player?.propertyTaxFreezeAt || unpaidBillDeadline(player);
  return freezeAt && now >= freezeAt ? freezeAt : null;
}

function frozenLastClaim(claim, freezeAt, intervalMs) {
  if (!claim || typeof claim.lastClaim !== 'number' || intervalMs <= 0) {
    return claim?.lastClaim ?? 0;
  }
  const last = claim.lastClaim;
  // Already paid past the freeze (possible for bills from before the deadline was
  // enforced): start a fresh interval, so they don't wait extra after paying.
  if (last > freezeAt) return freezeAt;
  if (last + intervalMs > freezeAt) {
    return last;
  }
  const intervals = Math.floor((freezeAt - last) / intervalMs);
  return last + intervals * intervalMs;
}

function buildFrozenClaims(claims, freezeAt, intervalMs) {
  if (!freezeAt) return null;
  return claims.map(claim => ({
  name: claim.name,
  lastClaim: frozenLastClaim(claim, freezeAt, intervalMs),
  rate: claim.rate,
  rateRaw: claim.rateRaw,
  rateHistory: claim.rateHistory || []
}));
}

// ─── Single-purpose helpers ──────────────────────────────────────────

/**
 * Returns the list of week-start timestamps that still need processing.
 * Does not calculate money or freeze anything.
 */
function weeksToProcess(lastProcessedId, allTicks, now) {
  if (lastProcessedId) {
    const lastStart = DateTime.fromISO(lastProcessedId, { zone: ZONE })
      .set({ hour: 7, minute: 0, second: 0, millisecond: 0 })
      .toMillis();
    const start = nextWeekStart(lastStart);
    const weeks = [];
    let cursor = start;
    while (nextWeekStart(cursor) <= now) {
      weeks.push(cursor);
      cursor = nextWeekStart(cursor);
    }
    return weeks;
  }

  if (allTicks.length === 0) return [];

  const earliestTick = Math.min(...allTicks.map(t => t.endTime));
  let candidate = weekStartContaining(earliestTick);
  if (candidate < FEATURE_LAUNCH_TS) candidate = FEATURE_LAUNCH_TS;

  const weeks = [];
  let cursor = candidate;
  while (nextWeekStart(cursor) <= now) {
    weeks.push(cursor);
    cursor = nextWeekStart(cursor);
  }
  return weeks;
}

/**
 * Income that belongs to a closed tax week.
 * A tick ending exactly at the next Sunday 7:00am belongs to the following week.
 *
 * On the freeze week only, exclude the grace window (7:00am–3:00pm on the
 * Sunday that starts this week). Those ticks are reserved for the trailing bill
 * and must not also be counted in the normal week bill.
 */
function incomeForWeek(ticks, weekStart, freezeAt) {
  const weekEnd = nextWeekStart(weekStart);
  const isFreezeWeek = freezeAt && weekStartContaining(freezeAt) === weekStart;

  return ticks
    .filter(t => {
      if (t.endTime < weekStart || t.endTime >= weekEnd) return false;
      if (isFreezeWeek) {
        const graceEnd = graceDeadline(weekStart); // 3pm on the Sunday that starts this week
        if (t.endTime >= weekStart && t.endTime < graceEnd) return false;
      }
      return true;
    })
    .reduce((sum, t) => sum + (t.amount || 0), 0);
}

/**
 * Decides whether freeze should turn on for this assessment Sunday.
 * Returns the freeze timestamp if it should, otherwise null.
 */
function shouldFreezeAt(weekStart, now, alreadyFrozen) {
  if (alreadyFrozen) return null;
  const assessmentTime = nextWeekStart(weekStart);
  const deadline = graceDeadline(assessmentTime);
  return now >= deadline ? deadline : null;
}

/**
 * Grace income (7:00am–3:00pm) on the freeze Sunday.
 * Prefers the snapshot when one exists.
 */
function graceIncomeForTrailing(ticks, freezeAt, snapshot) {
  if (snapshot != null) return snapshot;
  if (!freezeAt) return 0;

  // The grace window always starts at 7:00am London on the same Sunday
  // that freezeAt belongs to, regardless of the exact freeze timestamp.
  const weekStart = weekStartContaining(freezeAt);
  const graceStart = weekStart;               // 7:00am
  const graceEnd = graceDeadline(weekStart);  // 3:00pm (or whatever you set)

  return ticks
    .filter(t => t.endTime >= graceStart && t.endTime < graceEnd)
    .reduce((sum, t) => sum + (t.amount || 0), 0);
}

/**
 * Adds the trailing grace bill once, on the Sunday after the first unpaid freeze.
 */
function applyTrailingBill(unpaid, freezeAt, trailingAlreadyAdded, ticks, snapshot, now) {
  if (trailingAlreadyAdded || !freezeAt) {
    return { unpaid, trailingAlreadyAdded, snapshot };
  }

  const freezeWeekStart = weekStartContaining(freezeAt);
  const followingSunday = nextWeekStart(freezeWeekStart);
  if (now < followingSunday) {
    return { unpaid, trailingAlreadyAdded, snapshot };
  }

  const graceIncome = graceIncomeForTrailing(ticks, freezeAt, snapshot);
  const trailing = billFromIncome(graceIncome);
  return {
    unpaid: unpaid + trailing,
    trailingAlreadyAdded: true,
    snapshot: snapshot != null ? snapshot : graceIncome
  };
}

// ─── Main orchestrator ───────────────────────────────────────────────

function rebuildTax(player, now, { estateIncome, intervalMs }) {
  const owned = Array.isArray(player.ownedProperties) ? player.ownedProperties : [];
  if (owned.length === 0) {
    return {
      unpaidBill: 0,
      freezeActive: false,
      freezeAt: null,
      lastProcessedWeek: player.propertyTaxLastProcessedWeek || null,
      trailingAlreadyAdded: false,
      shouldHideSection: true,
      frozenClaims: null,
      graceIncomeSnapshot: player.propertyTaxGraceIncomeSnapshot || null
    };
  }

  const claims = (player.propertyClaims || []).filter(c => owned.includes(c.name));

  const freezeAtExisting = player.propertyTaxFreezeAt || activeFreezeAt(player, now);
  const cap = (freezeAtExisting && freezeAtExisting < now) ? freezeAtExisting : now;

  const storedTicks = Array.isArray(player.propertyIncomeTicks) ? player.propertyIncomeTicks : [];
let allTicks;
if (storedTicks.length > 0) {
  // Prefer stored ticks even if they are all future-dated.
  // Filter strictly, but do not fall back to reconstruction.
  allTicks = storedTicks.filter(t =>
    t &&
    typeof t.endTime === 'number' &&
    t.endTime <= cap &&
    owned.includes(t.property)
  );
} else {
  // Only reconstruct when there are truly no stored ticks at all.
  allTicks = [];
  for (const claim of claims) {
    allTicks.push(...reconstructTicks(claim, player, cap, estateIncome, intervalMs));
  }
}

  const weeks = weeksToProcess(
    player.propertyTaxLastProcessedWeek || null,
    allTicks,
    now
  );

  let unpaid = player.propertyTaxUnpaidBill || 0;
  let freezeActive = !!freezeAtExisting && now >= freezeAtExisting;
  let freezeAt = freezeAtExisting;
  let trailingAlreadyAdded = !!player.propertyTaxTrailingAlreadyAdded;
  let lastProcessedWeek = player.propertyTaxLastProcessedWeek || null;
  let graceIncomeSnapshot = (typeof player.propertyTaxGraceIncomeSnapshot === 'number')
    ? player.propertyTaxGraceIncomeSnapshot
    : null;

  for (const weekStart of weeks) {
    // Once freeze has happened and the trailing bill has been added,
    // later weeks add nothing. Still advance the cursor.
    if (freezeActive && trailingAlreadyAdded) {
      lastProcessedWeek = weekId(weekStart);
      continue;
    }

    const income = incomeForWeek(allTicks, weekStart, freezeAt);
    const weekBill = billFromIncome(income);

    const freezeWeekStart = freezeAt ? weekStartContaining(freezeAt) : null;
    const isAtOrBeforeFreezeWeek = !freezeWeekStart || weekStart <= freezeWeekStart;

    if (weekBill > 0 && (isAtOrBeforeFreezeWeek || !freezeActive)) {
      unpaid += weekBill;
    }

    const newFreeze = shouldFreezeAt(weekStart, now, freezeActive);
    if (newFreeze) {
      freezeActive = true;
      freezeAt = newFreeze;
      if (graceIncomeSnapshot == null) {
        graceIncomeSnapshot = graceIncomeForTrailing(allTicks, freezeAt, null);
      }
    }

    lastProcessedWeek = weekId(weekStart);
  }

  // Freeze being switched on by the deadline check above: remember the grace income.
  if (freezeActive && graceIncomeSnapshot == null) {
    graceIncomeSnapshot = graceIncomeForTrailing(allTicks, freezeAt, null);
  }

  const trailingResult = applyTrailingBill(
    unpaid,
    freezeAt,
    trailingAlreadyAdded,
    allTicks,
    graceIncomeSnapshot,
    now
  );
  unpaid = trailingResult.unpaid;
  trailingAlreadyAdded = trailingResult.trailingAlreadyAdded;
  if (trailingResult.snapshot != null) {
    graceIncomeSnapshot = trailingResult.snapshot;
  }

  return {
    unpaidBill: unpaid,
    freezeActive,
    freezeAt,
    lastProcessedWeek,
    trailingAlreadyAdded,
    shouldHideSection: unpaid <= 0,
    frozenClaims: freezeActive ? buildFrozenClaims(claims, freezeAt, intervalMs) : null,
    graceIncomeSnapshot
  };
}


function getNextPropertyTaxBillAt(now = Date.now()) {
  // Billing occurs when a tax week closes: the next Sunday 07:00 Europe/London.
  // The client must display this exact timestamp and must not calculate it.
  const currentWeekStart = weekStartContaining(now);
  return nextWeekStart(currentWeekStart);
}

module.exports = {
  TAX_RATE,
  FEATURE_LAUNCH_TS,
  weekStartContaining,
  nextWeekStart,
  graceDeadline,
  weekId,
  billFromIncome,
  reconstructTicks,
  unpaidBillDeadline,
  activeFreezeAt,
  frozenLastClaim,
  rebuildTax,
  getNextPropertyTaxBillAt,
  getCurrentPeriodPropertyIncome,
  weeksToProcess,
  incomeForWeek,
  shouldFreezeAt,
  applyTrailingBill,
};