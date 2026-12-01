/**
 * Pure calculation helpers for the properties feature.
 * No side-effects, no Firestore, no sockets – fully unit-testable.
 *
 * Each propertyClaims row:
 *   { name, lastClaim, rate, rateRaw }
 *
 * rateRaw is base income plus upgrades, before the Estate percent.
 * rate is floor(rateRaw * estate) at the last time the tag was rewritten.
 *
 * An overdue interval pays from rateRaw, using only Estate courses whose
 * finish time is before that interval came due. An interval that was already
 * owed before the course finished keeps the old percent.
 *
 * Old rows with no rateRaw pay the stored rate. The following interval is
 * stamped with both rate and rateRaw.
 *
 * getCurrentRate is floor((base + upgrades) * estate), never a separate
 * 1% on each upgrade. Micropod with no upgrades: 840, 848, 856, 865.
 */

const {
  PROPERTIES,
  UPGRADE_COSTS,
  UPGRADE_BOOSTS,
  CLAIM_INTERVAL_MS
} = require('./constants')

function getProperty(name) {
  return PROPERTIES.find(p => p.name === name) || null
}

function getUpgradeCost(propertyName, upgradeName) {
  return UPGRADE_COSTS[upgradeName]?.[propertyName]
}

function getUpgradeBoost(propertyName, upgradeName) {
  return UPGRADE_BOOSTS[upgradeName]?.[propertyName] || 0
}

/**
 * Sum all owned upgrade boosts for a single property.
 */
function calculateBoost(propertyName, ownedUpgradeNames = []) {
  let boost = 0
  for (const up of ownedUpgradeNames) {
    boost += UPGRADE_BOOSTS[up]?.[propertyName] || 0
  }
  return boost
}

/**
 * Finished Estate Management courses only. In-progress courses do not count.
 * Intelligence is not rechecked here; it is a purchase gate only.
 */
function finishedEstateTiers(player, now = Date.now()) {
  const done = player?.completedCourses || []
  const ids = ['property-acumen', 'advanced-property-acumen', 'exceptional-property-acumen']
  return ids.filter(id =>
    done.some(c => c.id === id && (c.completionTime ?? 0) <= now)
  ).length
}

/**
 * Whole-payment bonus, rounded down.
 * 0 courses = raw, 1 = 1%, 2 = 2%, 3 = 3%.
 * Micropod: 840, 848, 856, 865.
 */
function estateIncome(raw, player, now = Date.now()) {
  return Math.floor(raw * (1 + 0.01 * finishedEstateTiers(player, now)))
}

/**
 * The two numbers written on a building.
 * rateRaw is before the percent. rate is after it, rounded down once.
 */
function getRateStamp(propertyName, ownedUpgradeNames = [], player = null, now = Date.now()) {
  const prop = getProperty(propertyName)
  if (!prop) return { rate: 0, rateRaw: 0 }
  const rateRaw = prop.income + calculateBoost(propertyName, ownedUpgradeNames)
  const rate = player ? estateIncome(rateRaw, player, now) : rateRaw
  return { rate, rateRaw }
}

/**
 * $ per interval at the player's current upgrades and finished Estate courses.
 */
function getCurrentRate(propertyName, ownedUpgradeNames = [], player = null, now = Date.now()) {
  return getRateStamp(propertyName, ownedUpgradeNames, player, now).rate
}

/**
 * Pay every complete interval on one building.
 * Does not look at upgrades bought after rateRaw was stamped.
 */
function awardDueIntervals(claim, player, ownedUps, now) {
  const intervalMs = CLAIM_INTERVAL_MS
  const lastClaim = claim.lastClaim || 0
  const elapsedMs = now - lastClaim
  const stamp = getRateStamp(claim.name, ownedUps, player, now)
  const storedRate = (typeof claim.rate === 'number') ? claim.rate : stamp.rate
  const lockedRaw = (typeof claim.rateRaw === 'number') ? claim.rateRaw : null

  if (elapsedMs < intervalMs) {
    const updated = {
      name: claim.name,
      lastClaim,
      rate: storedRate
    }
    if (lockedRaw != null) updated.rateRaw = lockedRaw
    return { award: 0, intervals: 0, dueTime: null, updated }
  }

  const intervals = Math.floor(elapsedMs / intervalMs)
  let award = 0
  for (let i = 0; i < intervals; i++) {
    const intervalEnd = lastClaim + (i + 1) * intervalMs
    if (lockedRaw == null) {
      award += storedRate
    } else {
      // Tiers finished before this interval came due. Not tiers from later.
      award += estateIncome(lockedRaw, player, intervalEnd - 1)
    }
  }

  return {
    award,
    intervals,
    dueTime: lastClaim + intervalMs,
    updated: {
      name: claim.name,
      lastClaim: lastClaim + intervals * intervalMs,
      rate: stamp.rate,
      rateRaw: stamp.rateRaw
    }
  }
}

/**
 * Calculate the full claim award for a player.
 *
 * Returns:
 *   totalAward     – sum of all property income due now
 *   updatedClaims  – claim timestamps + rates after awarding
 *   details        – one entry per property that paid (used by bookkeeping policy)
 */
function calculateClaimAward(player, now = Date.now()) {
  const claims = player.propertyClaims || []
  const owned = player.ownedProperties || []
  const ownedUpgrades = player.ownedUpgrades || {}

  let totalAward = 0
  const updatedClaims = []
  const details = []

  for (const claim of claims) {
    if (!owned.includes(claim.name)) continue

    const prop = getProperty(claim.name)
    if (!prop) continue

    const ownedUps = ownedUpgrades[claim.name] || []
    const result = awardDueIntervals(claim, player, ownedUps, now)

    if (result.award <= 0) {
      updatedClaims.push(result.updated)
      continue
    }

    totalAward += result.award

    details.push({
      name: claim.name,
      award: result.award,
      intervals: result.intervals,
      dueTime: result.dueTime,
      lastClaim: result.updated.lastClaim
    })

    updatedClaims.push(result.updated)
  }

  return {
    totalAward,
    updatedClaims,
    details,
    playerBefore: player
  }
}

/**
 * Earliest next claim time across all owned properties.
 * Used by the scheduler.
 */
function getEarliestNextClaimTime(claims, owned) {
  if (!claims || !owned || claims.length === 0 || owned.length === 0) return null

  const intervalMs = CLAIM_INTERVAL_MS
  const times = claims
    .filter(c => owned.includes(c.name) && typeof c.lastClaim === 'number')
    .map(c => c.lastClaim + intervalMs)

  return times.length > 0 ? Math.min(...times) : null
}

/**
 * Pay complete overdue intervals for one building.
 * Moves lastClaim to the start of the interval still in progress and
 * stamps that interval with the current rate and rateRaw.
 * The caller adds the new upgrade after this, then restamps both numbers.
 */
function settleOverdueForProperty(player, propertyName, now = Date.now()) {
  const claims = (player.propertyClaims || []).map(c => ({ ...c }))
  const claim = claims.find(c => c.name === propertyName)
  if (!claim || typeof claim.lastClaim !== 'number') {
    return { award: 0, claims, details: [] }
  }

  const ownedUps = player.ownedUpgrades?.[propertyName] || []
  const result = awardDueIntervals(claim, player, ownedUps, now)
  if (result.award <= 0) {
    return { award: 0, claims, details: [] }
  }

  claim.lastClaim = result.updated.lastClaim
  claim.rate = result.updated.rate
  claim.rateRaw = result.updated.rateRaw

  return {
    award: result.award,
    claims,
    details: [{
      name: propertyName,
      award: result.award,
      intervals: result.intervals,
      dueTime: result.dueTime,
      lastClaim: result.updated.lastClaim
    }]
  }
}

/**
 * Validate that a property can be bought by this player data.
 */
function validateBuyProperty(player, propertyName) {
  const owned = player.ownedProperties || []
  if (owned.includes(propertyName)) return 'already_owned'

  const prop = getProperty(propertyName)
  if (!prop) return 'invalid_property'

  return null
}

/**
 * Validate that an upgrade can be bought.
 */
function validateBuyUpgrade(player, propertyName, upgradeName) {
  const owned = player.ownedProperties || []
  if (!owned.includes(propertyName)) return 'property_not_owned'

  const ownedUps = player.ownedUpgrades?.[propertyName] || []
  if (ownedUps.includes(upgradeName)) return 'already_owned'

  const cost = getUpgradeCost(propertyName, upgradeName)
  if (cost === undefined) return 'invalid_upgrade'

  return null
}

module.exports = {
  getProperty,
  getUpgradeCost,
  getUpgradeBoost,
  calculateBoost,
  finishedEstateTiers,
  estateIncome,
  getRateStamp,
  getCurrentRate,
  awardDueIntervals,
  calculateClaimAward,
  settleOverdueForProperty,
  getEarliestNextClaimTime,
  validateBuyProperty,
  validateBuyUpgrade,
  PROPERTIES,
  CLAIM_INTERVAL_MS,
}