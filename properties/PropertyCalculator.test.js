const { getNextPayouts, CLAIM_INTERVAL_MS } = require('./PropertyCalculator')

describe('getNextPayouts – locked rate of open cycle', () => {
  const basePlayer = {
    ownedProperties: ['Micropod'],
    ownedUpgrades: { Micropod: [] },
    completedCourses: [],
    propertyClaims: [{
      name: 'Micropod',
      lastClaim: 1_000_000,
      rate: 840,
      rateRaw: 840
    }]
  }

  test('returns locked rate while cycle is in progress', () => {
    const now = basePlayer.propertyClaims[0].lastClaim + (CLAIM_INTERVAL_MS / 2)
    const payouts = getNextPayouts(basePlayer, now)
    expect(payouts.Micropod).toBe(840)
  })

  test('applies estate boost at interval end even if course finished mid-cycle', () => {
    const player = {
      ...basePlayer,
      completedCourses: [{
        id: 'property-acumen',
        completionTime: basePlayer.propertyClaims[0].lastClaim + 1000
      }]
    }
    const now = basePlayer.propertyClaims[0].lastClaim + (CLAIM_INTERVAL_MS / 2)
    const payouts = getNextPayouts(player, now)
    // Design A: estate boost is evaluated at interval end
    expect(payouts.Micropod).toBe(848)
  })

  test('returns new rate only after the open cycle has finished', () => {
    const player = {
      ...basePlayer,
      completedCourses: [{
        id: 'property-acumen',
        completionTime: basePlayer.propertyClaims[0].lastClaim + 1000
      }]
    }
    // Move time past the end of the locked cycle
    const now = basePlayer.propertyClaims[0].lastClaim + CLAIM_INTERVAL_MS + 1000
    const payouts = getNextPayouts(player, now)
    expect(payouts.Micropod).toBe(848) // 840 * 1.01
  })

  test('returns current rate when no cycle is in progress', () => {
    const player = {
      ...basePlayer,
      propertyClaims: [{
        name: 'Micropod',
        lastClaim: 0, // long ago
        rate: 840,
        rateRaw: 840
      }]
    }
    const payouts = getNextPayouts(player, Date.now())
    expect(payouts.Micropod).toBe(840)
  })
})

describe('getNextPayouts – boundary and edge cases', () => {
  const basePlayer = {
    ownedProperties: ['Micropod'],
    ownedUpgrades: { Micropod: [] },
    completedCourses: [],
    propertyClaims: [{
      name: 'Micropod',
      lastClaim: 1_000_000,
      rate: 840,
      rateRaw: 840
    }]
  }

  test('uses locked rate when elapsed is exactly 0', () => {
    const now = basePlayer.propertyClaims[0].lastClaim  // elapsed === 0
    const payouts = getNextPayouts(basePlayer, now)
    expect(payouts.Micropod).toBe(840)
  })

  test('uses locked rate when elapsed is just below the interval', () => {
    const now = basePlayer.propertyClaims[0].lastClaim + CLAIM_INTERVAL_MS - 1
    const payouts = getNextPayouts(basePlayer, now)
    expect(payouts.Micropod).toBe(840)
  })

  test('switches to current rate only after the interval has fully elapsed', () => {
    const player = {
      ...basePlayer,
      completedCourses: [{
        id: 'property-acumen',
        completionTime: basePlayer.propertyClaims[0].lastClaim + 1000
      }]
    }
    const now = basePlayer.propertyClaims[0].lastClaim + CLAIM_INTERVAL_MS
    const payouts = getNextPayouts(player, now)
    expect(payouts.Micropod).toBe(848)
  })

  test('estate boost is evaluated at interval end, even if course finishes later in the cycle', () => {
    const lastClaim = 1_000_000
    const player = {
        ownedProperties: ['Micropod'],
        ownedUpgrades: { Micropod: [] },
        completedCourses: [{
        id: 'property-acumen',
        completionTime: lastClaim + CLAIM_INTERVAL_MS - 500  // finishes near the end
        }],
        propertyClaims: [{
        name: 'Micropod',
        lastClaim,
        rate: 840,
        rateRaw: 840
        }]
    }

    // Even mid-cycle, the function looks ahead to the interval end
    // and applies the boost that will be active then
    const midCycle = lastClaim + (CLAIM_INTERVAL_MS / 2)
    expect(getNextPayouts(player, midCycle).Micropod).toBe(848)

    // Same result near the end
    const nearEnd = lastClaim + CLAIM_INTERVAL_MS - 100
    expect(getNextPayouts(player, nearEnd).Micropod).toBe(848)
    })

  test('handles multiple properties independently', () => {
    const player = {
      ownedProperties: ['Micropod', 'Cottage'],
      ownedUpgrades: { Micropod: [], Cottage: ['Fiber Optic'] },
      completedCourses: [],
      propertyClaims: [
        { name: 'Micropod', lastClaim: 1_000_000, rate: 840, rateRaw: 840 },
        { name: 'Cottage', lastClaim: 1_000_000, rate: 2190, rateRaw: 2190 }
      ]
    }
    const now = 1_000_000 + (CLAIM_INTERVAL_MS / 2)
    const payouts = getNextPayouts(player, now)
    expect(payouts.Micropod).toBe(840)
    expect(payouts.Cottage).toBe(2190)
  })

  test('ignores claims for properties the player no longer owns', () => {
    const player = {
      ownedProperties: ['Micropod'],
      ownedUpgrades: {},
      completedCourses: [],
      propertyClaims: [
        { name: 'Micropod', lastClaim: 1_000_000, rate: 840, rateRaw: 840 },
        { name: 'Cottage', lastClaim: 1_000_000, rate: 2150, rateRaw: 2150 } // not owned
      ]
    }
    const payouts = getNextPayouts(player, 1_000_000 + 1000)
    expect(payouts.Micropod).toBe(840)
    expect(payouts.Cottage).toBeUndefined()
  })

  test('returns empty object when player has no properties', () => {
    const payouts = getNextPayouts({ ownedProperties: [], propertyClaims: [] })
    expect(payouts).toEqual({})
  })
})