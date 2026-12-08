/**
 * Pure calculation helpers for the properties feature.
 * No side-effects, no Firestore, no sockets – fully unit-testable.
 *
 * Change for Property Tax:
 * awardDueIntervals and calculateClaimAward now also return the individual
 * ticks that were awarded, each with the locked rateRaw that was used.
 * These ticks are stored by PropertyService so tax rebuilds use historical rates.
 *
 * Server-authoritative display:
 * getNextPayouts returns the exact next-cycle payout the server will use
 * for every owned property. The client must display these numbers and
 * must not recalculate them.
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
 * Returns the exact amount the server will pay for the current open interval
 * on every owned property.
 *
 * - If a cycle is already in progress, it uses the locked rateRaw
 *   (the same logic awardDueIntervals uses when the interval ends).
 * - If no cycle is in progress, it returns the current rate
 *   (the rate that will be locked when the next cycle starts).
 *
 * Client must display these values and must not recalculate them.
 */
function getNextPayouts(player, now = Date.now()) {
  const claims = Array.isArray(player?.propertyClaims) ? player.propertyClaims : []
  const owned = Array.isArray(player?.ownedProperties) ? player.ownedProperties : []
  const ownedUpgrades = player?.ownedUpgrades || {}
  const result = {}

  const freezeAt = player?.propertyTaxFreezeAt
  const isFrozen = !!(freezeAt && now >= freezeAt)

  for (const claim of claims) {
    if (!owned.includes(claim.name)) continue

    const ownedUps = ownedUpgrades[claim.name] || []
    const lastClaim = claim.lastClaim || 0
    const elapsed = now - lastClaim

    // A cycle that was still open when freeze started should keep showing
    // its locked rate for the entire freeze, even if wall-clock time has
    // already passed the original interval end.
    const wasOpenAtFreeze = isFrozen && (lastClaim + CLAIM_INTERVAL_MS > freezeAt)

    // Use locked rate if the cycle is still open by wall clock
    // OR we are frozen and this cycle was open at freeze time.
    if ((elapsed > 0 && elapsed < CLAIM_INTERVAL_MS) || wasOpenAtFreeze) {
      const lockedRaw = (typeof claim.rateRaw === 'number') ? claim.rateRaw : null
      const storedRate = (typeof claim.rate === 'number') ? claim.rate : null

      if (lockedRaw != null) {
        // Same calculation awardDueIntervals uses at interval end
        result[claim.name] = estateIncome(lockedRaw, player, lastClaim + CLAIM_INTERVAL_MS - 1)
      } else if (storedRate != null) {
        result[claim.name] = storedRate
      } else {
        // Fallback (should not happen with current data)
        const stamp = getRateStamp(claim.name, ownedUps, player, now)
        result[claim.name] = stamp.rate
      }
    } else {
      // No open cycle (or cycle just finished) → current rate will be locked next
      const stamp = getRateStamp(claim.name, ownedUps, player, now)
      result[claim.name] = stamp.rate
    }
  }

  return result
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
  getNextPayouts,
  awardDueIntervals,
  calculateClaimAward,
  settleOverdueForProperty,
  getEarliestNextClaimTime,
  validateBuyProperty,
  validateBuyUpgrade,
  PROPERTIES,
  CLAIM_INTERVAL_MS,
}