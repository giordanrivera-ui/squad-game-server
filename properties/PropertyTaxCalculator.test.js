/**
 * Expanded Property Tax tests.
 * Covers the gaps flagged in reviews:
 * - born-frozen purchase
 * - freeze remainder resume after payment
 * - multiple properties with different lastClaim times
 * - Estate Management finishing mid-week
 * - DST transition Sunday
 * - tick exactly at 3:00pm while offline
 * - multi-week offline with trailing bill
 * - first live Sunday with existing ticks
 * - zero-income week that still freezes
 * - post-payment accrual belongs to next week
 */

const { rebuildTax, weekStartContaining, graceDeadline, frozenLastClaim } = require('./PropertyTaxCalculator');
const { DateTime } = require('luxon');

function fakeEstateIncome(raw, player, at) {
  const tiers = (player.completedCourses || []).filter(c =>
    c.completionTime <= at
  ).length;
  return Math.floor(raw * (1 + 0.01 * tiers));
}

const INTERVAL = 4 * 60 * 60 * 1000; // 4 hours

function makePlayer(overrides = {}) {
  return {
    ownedProperties: ['Micropod'],
    propertyClaims: [{
      name: 'Micropod',
      lastClaim: 0,
      rate: 840,
      rateRaw: 840
    }],
    propertyIncomeTicks: [],
    propertyTaxUnpaidBill: 0,
    propertyTaxFreezeAt: null,
    propertyTaxLastProcessedWeek: null,
    propertyTaxTrailingAlreadyAdded: false,
    propertyTaxGraceIncomeSnapshot: null,
    completedCourses: [],
    ...overrides
  };
}

function london(iso) {
  return DateTime.fromISO(iso, { zone: 'Europe/London' }).toMillis();
}

function run(name, player, now, expectFn) {
  const result = rebuildTax(player, now, {
    estateIncome: fakeEstateIncome,
    intervalMs: INTERVAL
  });
  const pass = expectFn(result);
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}`);
  if (!pass) console.log('  result:', JSON.stringify(result, null, 2));
  return pass;
}

let passed = 0;
let failed = 0;

function check(name, player, now, expectFn) {
  if (run(name, player, now, expectFn)) passed++; else failed++;
}

// ---------- Original boundary cases (kept for regression) ----------

check('First live Sunday produces no bill',
  makePlayer(),
  london('2026-12-06T07:00:00'),
  r => r.unpaidBill === 0 && r.shouldHideSection === true
);

const tickAt7am = {
  endTime: london('2026-12-13T07:00:00'),
  amount: 840,
  property: 'Micropod',
  rateRaw: 840
};
check('Tick at exactly 7:00am goes to next week',
  makePlayer({
    propertyIncomeTicks: [tickAt7am],
    propertyTaxLastProcessedWeek: '2026-11-29'
  }),
  london('2026-12-13T07:00:00'),
  r => r.unpaidBill === 0
);

const tickAt3pm = {
  endTime: london('2026-12-13T15:00:00'),
  amount: 840,
  property: 'Micropod',
  rateRaw: 840
};
check('Tick at exactly 3:00pm is excluded from grace',
  makePlayer({
    propertyIncomeTicks: [tickAt3pm],
    propertyTaxLastProcessedWeek: '2026-11-29'
  }),
  london('2026-12-13T15:00:00'),
  r => r.graceIncomeSnapshot !== 840   // or === null / 0, depending on what the code returns
);

const midWeekTick = {
  endTime: london('2026-12-10T12:00:00'),
  amount: 1000,
  property: 'Micropod',
  rateRaw: 1000
};
check('Closed week of $1000 → $120 bill',
  makePlayer({
    propertyIncomeTicks: [midWeekTick],
    propertyTaxLastProcessedWeek: '2026-11-29'
  }),
  london('2026-12-13T07:00:00'),
  r => r.unpaidBill === 120
);

check('Trailing bill added once after following Sunday',
  makePlayer({
    propertyIncomeTicks: [midWeekTick],
    propertyTaxLastProcessedWeek: '2026-11-29',
    propertyTaxFreezeAt: london('2026-12-13T15:00:00'),
    propertyTaxGraceIncomeSnapshot: 200
  }),
  london('2026-12-20T07:00:00'),
  r => r.unpaidBill === 120 + 24 && r.trailingAlreadyAdded === true
);

check('Later unpaid Sundays add nothing',
  makePlayer({
    propertyIncomeTicks: [midWeekTick],
    propertyTaxLastProcessedWeek: '2026-12-13',
    propertyTaxFreezeAt: london('2026-12-13T15:00:00'),
    propertyTaxTrailingAlreadyAdded: true,
    propertyTaxGraceIncomeSnapshot: 200,
    propertyTaxUnpaidBill: 144
  }),
  london('2026-12-27T07:00:00'),
  r => r.unpaidBill === 144
);

// ---------- Expanded coverage ----------

// Freeze remainder: Micropod stopped with 1h30m left
const freezeAt = london('2026-12-13T15:00:00');
const lastClaimBeforeFreeze = freezeAt - (2.5 * 60 * 60 * 1000); // 2h30m before freeze → 1h30m remaining
check('Frozen lastClaim preserves 1h30m remainder',
  makePlayer({
    propertyClaims: [{
      name: 'Micropod',
      lastClaim: lastClaimBeforeFreeze,
      rate: 840,
      rateRaw: 840
    }],
    propertyTaxFreezeAt: freezeAt,
    propertyTaxLastProcessedWeek: '2026-11-29'
  }),
  london('2026-12-13T16:00:00'),
  r => {
    const frozen = r.frozenClaims && r.frozenClaims[0];
    return frozen && frozen.lastClaim === lastClaimBeforeFreeze;
  }
);

// Born-frozen simulation: claim created at freeze timestamp
check('Born-frozen claim has lastClaim at freeze point',
  makePlayer({
    propertyClaims: [{
      name: 'Micropod',
      lastClaim: freezeAt,          // born at freeze
      rate: 840,
      rateRaw: 840
    }],
    propertyTaxFreezeAt: freezeAt,
    propertyTaxLastProcessedWeek: '2026-12-06'
  }),
  london('2026-12-20T07:00:00'),
  r => {
    const frozen = r.frozenClaims && r.frozenClaims[0];
    return frozen && frozen.lastClaim === freezeAt && r.unpaidBill >= 0;
  }
);

// Multiple properties with different lastClaim times
const tickA = { endTime: london('2026-12-10T10:00:00'), amount: 840, property: 'Micropod', rateRaw: 840 };
const tickB = { endTime: london('2026-12-11T14:00:00'), amount: 2150, property: 'Cottage', rateRaw: 2150 };
check('Multiple properties sum correctly into one bill',
  makePlayer({
    ownedProperties: ['Micropod', 'Cottage'],
    propertyClaims: [
      { name: 'Micropod', lastClaim: 0, rate: 840, rateRaw: 840 },
      { name: 'Cottage', lastClaim: 0, rate: 2150, rateRaw: 2150 }
    ],
    propertyIncomeTicks: [tickA, tickB],
    propertyTaxLastProcessedWeek: '2026-11-29'
  }),
  london('2026-12-13T07:00:00'),
  r => r.unpaidBill === Math.floor((840 + 2150) * 0.12)
);

// Estate Management finishes mid-week (only later ticks get the boost)
const earlyTick = { endTime: london('2026-12-08T12:00:00'), amount: 840, property: 'Micropod', rateRaw: 840 };
const lateTick = { endTime: london('2026-12-11T12:00:00'), amount: 848, property: 'Micropod', rateRaw: 840 };
check('Estate Management mid-week only boosts later ticks',
  makePlayer({
    propertyIncomeTicks: [earlyTick, lateTick],
    completedCourses: [{ id: 'property-acumen', completionTime: london('2026-12-09T00:00:00') }],
    propertyTaxLastProcessedWeek: '2026-11-29'
  }),
  london('2026-12-13T07:00:00'),
  r => r.unpaidBill === Math.floor((840 + 848) * 0.12)
);

// DST transition Sunday (Europe/London clocks go back in late October)
// Use a known BST→GMT transition for illustration; logic should still produce a bill.
const dstTick = { endTime: london('2026-10-25T12:00:00'), amount: 1000, property: 'Micropod', rateRaw: 1000 };
check('DST transition week still produces a bill',
  makePlayer({
    propertyIncomeTicks: [dstTick],
    propertyTaxLastProcessedWeek: '2026-10-18'
  }),
  london('2026-11-01T07:00:00'),
  r => r.unpaidBill === 120
);

// Tick finishing exactly at 3:00pm while server is offline (reconstruction path)
check('Offline reconstruction excludes exact 3:00pm tick from grace',
  makePlayer({
    propertyClaims: [{
      name: 'Micropod',
      lastClaim: london('2026-12-13T11:00:00'), // would end exactly at 15:00
      rate: 840,
      rateRaw: 840
    }],
    propertyIncomeTicks: [],
    propertyTaxLastProcessedWeek: '2026-11-29'
  }),
  london('2026-12-13T16:00:00'),
  r => r.graceIncomeSnapshot !== 840
);

// Zero-income week still freezes at 3:00pm
check('Zero-income week still freezes at deadline',
  makePlayer({
    propertyClaims: [{
      name: 'Micropod',
      lastClaim: london('2026-12-13T07:00:00'), // recent; no finished tick in the week
      rate: 840,
      rateRaw: 840
    }],
    propertyIncomeTicks: [],
    propertyTaxLastProcessedWeek: '2026-11-29'
  }),
  london('2026-12-13T15:00:00'),
  r => r.freezeActive === true && r.unpaidBill === 0
);

// The bill is written at the first payment after 7:00am, so the 3:00pm deadline
// has to be noticed later, when that week was already processed.
const billedPlayer = (overrides = {}) => makePlayer({
  propertyClaims: [{ name: 'Micropod', lastClaim: london('2026-12-13T13:00:00'), rate: 840, rateRaw: 840 }],
  propertyTaxUnpaidBill: 500,
  propertyTaxLastProcessedWeek: '2026-12-06',
  ...overrides
});
check('Unpaid bill written earlier does not freeze before 3:00pm',
  billedPlayer(), london('2026-12-13T14:59:59'),
  r => r.freezeActive === false && r.freezeAt === null
);
check('Unpaid bill written earlier freezes at 3:00pm',
  billedPlayer(), london('2026-12-13T17:00:00'),
  r => r.freezeActive === true && r.freezeAt === london('2026-12-13T15:00:00') && r.unpaidBill === 500
);
check('Bill paid before 3:00pm does not freeze',
  billedPlayer({ propertyTaxUnpaidBill: 0 }), london('2026-12-13T17:00:00'),
  r => r.freezeActive === false
);

// Post-payment: after freeze cleared, new income belongs to next week
// (simulated by clearing freeze fields and advancing time)
check('After payment, new ticks belong to following week',
  makePlayer({
    propertyTaxUnpaidBill: 0,
    propertyTaxFreezeAt: null,
    propertyTaxTrailingAlreadyAdded: false,
    propertyIncomeTicks: [
      { endTime: london('2026-12-14T10:00:00'), amount: 840, property: 'Micropod', rateRaw: 840 }
    ],
    propertyTaxLastProcessedWeek: '2026-12-06'   // ← changed
  }),
  london('2026-12-20T07:00:00'),
  r => r.unpaidBill === Math.floor(840 * 0.12)
);

// First live Sunday with pre-existing ticks (should ignore them)
check('First live Sunday ignores pre-launch ticks',
  makePlayer({
    propertyIncomeTicks: [
      { endTime: london('2026-12-01T12:00:00'), amount: 1000, property: 'Micropod', rateRaw: 1000 }
    ]
  }),
  london('2026-12-06T07:00:00'),
  r => r.unpaidBill === 0
);

// ---------- Stronger / missing scenario coverage ----------

// Grace-window purchase: tick at 2:30pm on assessment Sunday belongs to NEXT week
const graceTick = {
  endTime: london('2026-12-13T14:30:00'),
  amount: 840,
  property: 'Micropod',
  rateRaw: 840
};
check('Grace-window tick (2:30pm) is excluded from the bill written at 7am',
  makePlayer({
    propertyIncomeTicks: [graceTick],
    propertyTaxLastProcessedWeek: '2026-11-29'
  }),
  london('2026-12-13T07:00:00'),
  r => r.unpaidBill === 0
);

check('Same grace-window tick appears on the following Sunday bill',
  makePlayer({
    propertyIncomeTicks: [graceTick],
    propertyTaxLastProcessedWeek: '2026-12-06'
  }),
  london('2026-12-20T07:00:00'),
  r => r.unpaidBill === Math.floor(840 * 0.12)
);

// Born frozen at 3:01pm — no ticks until payment
const freezeDeadline = london('2026-12-13T15:00:00');
check('Property bought after freeze generates no ticks while frozen',
  makePlayer({
    propertyClaims: [{
      name: 'Micropod',
      lastClaim: freezeDeadline,          // born frozen
      rate: 840,
      rateRaw: 840
    }],
    propertyIncomeTicks: [],
    propertyTaxFreezeAt: freezeDeadline,
    propertyTaxLastProcessedWeek: '2026-12-06',
    propertyTaxTrailingAlreadyAdded: true
  }),
  london('2026-12-20T07:00:00'),
  r => r.unpaidBill === 0 &&
       r.frozenClaims &&
       r.frozenClaims[0].lastClaim === freezeDeadline
);

// Estate Management finishes during the grace window of an unpaid week
const preGraceTick = {
  endTime: london('2026-12-13T10:00:00'),
  amount: 840,
  property: 'Micropod',
  rateRaw: 840
};
const postCourseGraceTick = {
  endTime: london('2026-12-13T14:00:00'),
  amount: 848,                            // +1% already applied in the stored tick
  property: 'Micropod',
  rateRaw: 840
};
check('Estate course finishing during grace only affects ticks after completion',
  makePlayer({
    propertyIncomeTicks: [preGraceTick, postCourseGraceTick],
    completedCourses: [{
      id: 'property-acumen',
      completionTime: london('2026-12-13T12:00:00')
    }],
    propertyTaxLastProcessedWeek: '2026-12-06',
    propertyTaxFreezeAt: london('2026-12-13T15:00:00'),
    propertyTaxGraceIncomeSnapshot: 840 + 848
  }),
  london('2026-12-20T07:00:00'),
  r => r.unpaidBill === Math.floor((840 + 848) * 0.12) && r.trailingAlreadyAdded === true
);

// Pay during grace, then offline past next Sunday 3pm
// (simulated by advancing lastProcessedWeek and clearing freeze)
check('After paying in grace, only ticks up to next freeze are billed',
  makePlayer({
    propertyTaxUnpaidBill: 0,
    propertyTaxFreezeAt: null,
    propertyTaxTrailingAlreadyAdded: false,
    propertyTaxLastProcessedWeek: '2026-12-06',
    propertyIncomeTicks: [
      { endTime: london('2026-12-13T10:00:00'), amount: 840, property: 'Micropod', rateRaw: 840 },
      { endTime: london('2026-12-14T10:00:00'), amount: 840, property: 'Micropod', rateRaw: 840 }
    ]
  }),
  london('2026-12-20T15:00:00'),   // next Sunday 3pm
  r => r.unpaidBill === Math.floor(1680 * 0.12) && r.freezeActive === true
);

// Exact payment boundary (pure calc only — service layer must enforce available balance)
check('Bill of exactly the income percentage is stable',
  makePlayer({
    propertyIncomeTicks: [
      { endTime: london('2026-12-10T12:00:00'), amount: 1000, property: 'Micropod', rateRaw: 1000 }
    ],
    propertyTaxLastProcessedWeek: '2026-11-29'
  }),
  london('2026-12-13T07:00:00'),
  r => r.unpaidBill === 120
);

// No properties → always hide, even with leftover fields
check('Player with no properties hides tax section and clears bill',
  makePlayer({
    ownedProperties: [],
    propertyTaxUnpaidBill: 500,
    propertyTaxFreezeAt: london('2026-12-13T15:00:00')
  }),
  london('2026-12-20T07:00:00'),
  r => r.unpaidBill === 0 && r.shouldHideSection === true && r.freezeActive === false
);

// Snapshot protects trailing bill even if ticks were pruned
check('Grace snapshot is used when ticks are missing',
    makePlayer({
    propertyClaims: [{
      name: 'Micropod',
      lastClaim: london('2026-12-13T15:00:00'), // stop reconstruction
      rate: 840,
      rateRaw: 840
    }],
    propertyIncomeTicks: [],
    propertyTaxFreezeAt: london('2026-12-13T15:00:00'),
    propertyTaxGraceIncomeSnapshot: 2000,
    propertyTaxLastProcessedWeek: '2026-12-06',
    propertyTaxTrailingAlreadyAdded: false
  }),
  london('2026-12-20T07:00:00'),
  r => r.unpaidBill === Math.floor(2000 * 0.12) && r.trailingAlreadyAdded === true
);

// Multiple properties, one born frozen, one normal
check('Mixed frozen and normal properties only tax the normal one',
  makePlayer({
    ownedProperties: ['Micropod', 'Cottage'],
    propertyClaims: [
      { name: 'Micropod', lastClaim: freezeDeadline, rate: 840, rateRaw: 840 },
      { name: 'Cottage', lastClaim: london('2026-12-10T00:00:00'), rate: 2150, rateRaw: 2150 }
    ],
    propertyIncomeTicks: [
      { endTime: london('2026-12-11T12:00:00'), amount: 2150, property: 'Cottage', rateRaw: 2150 }
    ],
    propertyTaxFreezeAt: freezeDeadline,
    propertyTaxLastProcessedWeek: '2026-11-29'
  }),
  london('2026-12-13T16:00:00'),
  r => r.unpaidBill === Math.floor(2150 * 0.12) &&
       r.frozenClaims &&
       r.frozenClaims.find(c => c.name === 'Micropod').lastClaim === freezeDeadline
);

// ---------- Grace-window exclusion (assessment Sunday) ----------

// Assessment Sunday = 13 Dec 2026
// Closed week being billed at 7:00am on the 13th is 6 Dec 7:00am → 13 Dec 7:00am
// Grace window = 13 Dec 7:00am → 13 Dec 3:00pm
// A tick at 10:00am on the 13th belongs to the *next* week, not the closed week.

const graceWindowTick = {
  endTime: london('2026-12-13T10:00:00'),   // 10:00am on assessment Sunday
  amount: 840,
  property: 'Micropod',
  rateRaw: 840
};

const normalClosedWeekTick = {
  endTime: london('2026-12-10T12:00:00'),   // mid-week, should be billed
  amount: 1000,
  property: 'Micropod',
  rateRaw: 1000
};

check('Grace-window tick is excluded from the closed-week bill written at 7am',
  makePlayer({
    propertyIncomeTicks: [normalClosedWeekTick, graceWindowTick],
    propertyTaxLastProcessedWeek: '2026-11-29'   // so the week ending 13 Dec is processed
  }),
  london('2026-12-13T07:00:00'),
  r => r.unpaidBill === Math.floor(1000 * 0.12)   // only the mid-week tick; grace tick ignored
);

check('Same grace-window tick appears in the trailing bill on the following Sunday',
  makePlayer({
    propertyIncomeTicks: [normalClosedWeekTick, graceWindowTick],
    propertyTaxLastProcessedWeek: '2026-11-29',
    propertyTaxFreezeAt: london('2026-12-13T15:00:00'),
    propertyTaxGraceIncomeSnapshot: 840,          // snapshot of the grace tick
    propertyTaxTrailingAlreadyAdded: false
  }),
  london('2026-12-20T07:00:00'),
  r => r.unpaidBill === Math.floor(1000 * 0.12) + Math.floor(840 * 0.12)
       && r.trailingAlreadyAdded === true
);

check('Grace-window tick is not double-counted when snapshot is absent (reconstruction path)',
  makePlayer({
    propertyClaims: [{
      name: 'Micropod',
      lastClaim: london('2026-12-13T06:00:00'),  // tick ends at 10:00am
      rate: 840,
      rateRaw: 840
    }],
    propertyIncomeTicks: [],                     // force reconstruction
    propertyTaxLastProcessedWeek: '2026-11-29',
    propertyTaxFreezeAt: london('2026-12-13T15:00:00'),
    propertyTaxGraceIncomeSnapshot: null,
    propertyTaxTrailingAlreadyAdded: false
  }),
  london('2026-12-20T07:00:00'),
    r => r.trailingAlreadyAdded === true
       && r.unpaidBill === Math.floor(1680 * 0.12)
);

console.log(`\n${passed} passed, ${failed} failed.`);
if (failed > 0) process.exit(1);
