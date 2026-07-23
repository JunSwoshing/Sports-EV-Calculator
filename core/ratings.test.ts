import { describe, expect, it } from 'vitest'
import { projectedMargin, teamStrength, type Unit } from './ratings.ts'

const UNITS: Unit[] = [
  { id: 'off', swing: 6.0 },
  { id: 'def', swing: 4.5 },
  { id: 'st', swing: 1.0 },
  { id: 'coach', swing: 0.8 },
]

describe('teamStrength', () => {
  it('is 0 for a league-average team (all ratings at 50)', () => {
    expect(teamStrength({ off: 50, def: 50, st: 50, coach: 50 }, UNITS)).toBeCloseTo(0, 9)
  })

  it('defaults missing unit ratings to 50 (no contribution)', () => {
    expect(teamStrength({}, UNITS)).toBeCloseTo(0, 9)
  })

  it('a perfect (100-rated) unit adds exactly its swing', () => {
    const strength = teamStrength({ off: 100, def: 50, st: 50, coach: 50 }, UNITS)
    expect(strength).toBeCloseTo(6.0, 9)
  })

  it('sums contributions across units proportionally', () => {
    const strength = teamStrength({ off: 90, def: 76, st: 55, coach: 88 }, UNITS)
    const expected =
      (90 - 50) * (6.0 / 50) + (76 - 50) * (4.5 / 50) + (55 - 50) * (1.0 / 50) + (88 - 50) * (0.8 / 50)
    expect(strength).toBeCloseTo(expected, 9)
  })
})

describe('projectedMargin', () => {
  it('is the strength differential on a neutral site with no situational adjustment', () => {
    expect(projectedMargin(5, 2)).toBeCloseTo(3, 9)
  })

  it('adds home field advantage for the home side', () => {
    expect(projectedMargin(5, 2, 1.8)).toBeCloseTo(4.8, 9)
  })

  it('adds a situational adjustment', () => {
    expect(projectedMargin(5, 2, 1.8, 0.5)).toBeCloseTo(5.3, 9)
  })
})
