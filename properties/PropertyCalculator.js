/**
 * Pure calculation helpers for the properties feature.
 * No side-effects, no Firestore, no sockets – fully unit-testable.
 *
 * Change for Property Tax:
 * awardDueIntervals and calculateClaimAward now also return the individual
 * ticks that were awarded, each with the locked rateRaw that was used.
 * These ticks are stored by PropertyService so tax rebuilds use historical rates.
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

function calculateBoost(propertyName, ownedUpgradeNames = []) {
  let boost = 0
  for (const up of ownedUpgradeNames) {
    boost += UPGRADE_BOOSTS[up]?.[propertyName] || 0
  }
  return boost
}

function finishedEstateTiers(player, now = Date.now()) {
  const done = player?.completedCourses || []
  const ids = ['property-acumen', 'advanced-property-acumen', 'exceptional-property-acumen']
  return ids.filter(id =>
    done.some(c => c.id === id && (c.completionTime ?? 0) <= now)
  ).length
}

function estateIncome(raw, player, now = Date.now()) {
  return Math.floor(raw * (1 + 0.01 * finishedEstateTiers(player, now)))
}

function getRateStamp(propertyName, ownedUpgradeNames = [], player = null, now = Date.now()) {
  const prop = getProperty(propertyName)
  if (!prop) return { rate: 0, rateRaw: 0 }
  const rateRaw = prop.income + calculateBoost(propertyName, ownedUpgradeNames)
  const rate = player ? estateIncome(rateRaw, player, now) : rateRaw
  return { rate, rateRaw }
}

function getCurrentRate(propertyName, ownedUpgradeNames = [], player = null, now = Date.now()) {
  return getRateStamp(propertyName, ownedUpgradeNames, player, now).rate
}

/**
 * Pay every complete interval on one building.
 * Also returns the individual ticks (with locked rateRaw) so they can be stored.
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
    return { award: 0, intervals: 0, dueTime: null, updated, ticks: [] }
  }

  const intervals = Math.floor(elapsedMs / intervalMs)
  let award = 0
  const ticks = []

  for (let i = 0; i < intervals; i++) {
    const intervalEnd = lastClaim + (i + 1) * intervalMs
    let amount
    if (lockedRaw == null) {
      amount = storedRate
    } else {
      amount = estateIncome(lockedRaw, player, intervalEnd - 1)
    }
    award += amount
    ticks.push({
      endTime: intervalEnd,
      amount,
      property: claim.name,
      rateRaw: lockedRaw
    })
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
    },
    ticks
  }
}

function calculateClaimAward(player, now = Date.now()) {
  const claims = player.propertyClaims || []
  const owned = player.ownedProperties || []
  const ownedUpgrades = player.ownedUpgrades || {}

  let totalAward = 0
  const updatedClaims = []
  const details = []
  const ticks = []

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
    ticks.push(...(result.ticks || []))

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
    ticks,
    playerBefore: player
  }
}

function getEarliestNextClaimTime(claims, owned) {
  if (!claims || !owned || claims.length === 0 || owned.length === 0) return null

  const intervalMs = CLAIM_INTERVAL_MS
  const times = claims
    .filter(c => owned.includes(c.name) && typeof c.lastClaim === 'number')
    .map(c => c.lastClaim + intervalMs)

  return times.length > 0 ? Math.min(...times) : null
}

function settleOverdueForProperty(player, propertyName, now = Date.now()) {
  const claims = (player.propertyClaims || []).map(c => ({ ...c }))
  const claim = claims.find(c => c.name === propertyName)
  if (!claim || typeof claim.lastClaim !== 'number') {
    return { award: 0, claims, details: [], ticks: [] }
  }

  const ownedUps = player.ownedUpgrades?.[propertyName] || []
  const result = awardDueIntervals(claim, player, ownedUps, now)
  if (result.award <= 0) {
    return { award: 0, claims, details: [], ticks: [] }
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
    }],
    ticks: result.ticks || []
  }
}

function validateBuyProperty(player, propertyName) {
  const owned = player.ownedProperties || []
  if (owned.includes(propertyName)) return 'already_owned'

  const prop = getProperty(propertyName)
  if (!prop) return 'invalid_property'

  return null
}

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
