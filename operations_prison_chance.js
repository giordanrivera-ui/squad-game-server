const { RANK, getRankIndex, checkRankTable, rowForRank, getRankTableForClient } = require('./utils');

// Players with at least this much overall power use the "armed" columns.
const ARMED_MIN_POWER = 30;
// Players above this much overall power get a further reduction.
const HIGH_POWER_THRESHOLD = 610;
const HIGH_POWER_REDUCTION = 0.02;
// Players with at least this much stealth get a reduction on every level.
const STEALTH_THRESHOLD = 10;
const STEALTH_REDUCTION = 0.01;
// Wearing the Apex Recon boots: 1 percentage point off on every level and rank.
const APEX_RECON_BOOTS = 'Apex Recon';
const APEX_RECON_REDUCTION = 0.01;

// Lower ranks spend less time in prison, for every operation and for a failed rescue.
const SHORT_SENTENCE_TOP_RANK = 'Private First Class'; // this rank and every rank below it
const SHORT_SENTENCE_CUT_MS = 10000;                   // 10 seconds

// How long this player goes to prison, from the normal sentence.
function getSentenceForRank(normalMs, exp) {
  return getRankIndex(exp) <= RANK[SHORT_SENTENCE_TOP_RANK] ? normalMs - SHORT_SENTENCE_CUT_MS : normalMs;
}

// Prison chance per rank. Rank XP boundaries live in RANK_THRESHOLDS
// (utils.js); this table only says what each rank gets.
//   unarmed: overall power below ARMED_MIN_POWER
//   armed:   overall power ARMED_MIN_POWER or more
const PRISON_CHANCE = checkRankTable({
  //                          unarmed               armed
  //                          low   mid   high      low   mid   high
  'Beggar':               { unarmed: [0.27, 0.47, 0.54], armed: [0.24, 0.44, 0.50] },
  'Thug':                 { unarmed: [0.25, 0.44, 0.52], armed: [0.22, 0.40, 0.47] },
  'Recruit':              { unarmed: [0.21, 0.42, 0.50], armed: [0.21, 0.37, 0.44] },
  'Private':              { unarmed: [0.20, 0.38, 0.45], armed: [0.19, 0.34, 0.41] },
  'Private First Class':  { unarmed: [0.19, 0.36, 0.42], armed: [0.17, 0.32, 0.38] },
  'Corporal':             { unarmed: [0.18, 0.34, 0.38], armed: [0.16, 0.30, 0.35] },
  'Sergeant':             { unarmed: [0.17, 0.31, 0.33], armed: [0.15, 0.29, 0.33] },
  'Sergeant First Class': { unarmed: [0.16, 0.29, 0.30], armed: [0.14, 0.27, 0.30] },
  'Warrant Officer':      { unarmed: [0.15, 0.26, 0.27], armed: [0.13, 0.24, 0.27] },
  'First Lieutenant':     { unarmed: [0.14, 0.25, 0.25], armed: [0.12, 0.23, 0.25] },
  'Captain':              { unarmed: [0.13, 0.24, 0.23], armed: [0.11, 0.22, 0.23] },
  'Major':                { unarmed: [0.12, 0.22, 0.21], armed: [0.10, 0.21, 0.21] },
  'Lieutenant Colonel':   { unarmed: [0.11, 0.20, 0.20], armed: [0.09, 0.20, 0.20] },
  'Colonel':              { unarmed: [0.10, 0.16, 0.18], armed: [0.08, 0.16, 0.18] },
  'General':              { unarmed: [0.08, 0.14, 0.16], armed: [0.07, 0.14, 0.16] },
  'General of the Army':  { unarmed: [0.07, 0.12, 0.15], armed: [0.06, 0.12, 0.15] },
  'Supreme Commander':    { unarmed: [0.06, 0.10, 0.14], armed: [0.05, 0.10, 0.14] },
}, 'PRISON_CHANCE');

const LEVEL_COLUMN = { low: 0, mid: 1, high: 2 };

// footwearName: name of the footwear the player has equipped (or null).
function getPrisonChance(level, exp, overallPower = 0, stealth = 0, footwearName = null) {
  const power = Number(overallPower) || 0;
  const row = rowForRank(exp, PRISON_CHANCE);
  const column = LEVEL_COLUMN[level] ?? LEVEL_COLUMN.low; // unknown level = low

  let prisonChance = (power >= ARMED_MIN_POWER ? row.armed : row.unarmed)[column];

  // Above HIGH_POWER_THRESHOLD power: a further 2 percentage points off.
  if (power > HIGH_POWER_THRESHOLD) {
    prisonChance = Math.max(0, prisonChance - HIGH_POWER_REDUCTION);
  }

  // STEALTH_THRESHOLD or more stealth: 1 percentage point off (stacks with power).
  if ((Number(stealth) || 0) >= STEALTH_THRESHOLD) {
    prisonChance = Math.max(0, prisonChance - STEALTH_REDUCTION);
  }

  // Apex Recon boots equipped: 1 percentage point off (stacks with the above).
  if (footwearName === APEX_RECON_BOOTS) {
    prisonChance = Math.max(0, prisonChance - APEX_RECON_REDUCTION);
  }

  // Round away floating-point noise (e.g. 0.14 - 0.02 = 0.12000000000000001).
  return Math.round(prisonChance * 10000) / 10000;
}

// The numbers above in a form the app can use, so it can show each player their
// own chance. If you change the rules in getPrisonChance (not just the numbers),
// also change prisonChanceFor in the app's socket_service.dart.
function getPrisonChanceForClient() {
  return {
    rows: getRankTableForClient().map(({ title, minExp }) => ({ minExp, ...PRISON_CHANCE[title] })),
    armedMinPower: ARMED_MIN_POWER,
    highPower: { above: HIGH_POWER_THRESHOLD, reduction: HIGH_POWER_REDUCTION },
    stealth: { from: STEALTH_THRESHOLD, reduction: STEALTH_REDUCTION },
    footwear: { name: APEX_RECON_BOOTS, reduction: APEX_RECON_REDUCTION },
  };
}

module.exports = { getPrisonChance, getPrisonChanceForClient, getSentenceForRank };
