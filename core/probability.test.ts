import { describe, expect, it } from 'vitest'
import { normCdf, winProbability } from './probability.ts'

describe('normCdf', () => {
  it('Φ(0) = 0.5', () => {
    expect(normCdf(0)).toBeCloseTo(0.5, 6)
  })

  it('Φ(1.96) = 0.975', () => {
    expect(normCdf(1.96)).toBeCloseTo(0.975, 4)
  })

  it('Φ(-1.96) = 0.025 (symmetry)', () => {
    expect(normCdf(-1.96)).toBeCloseTo(0.025, 4)
  })
})

describe('winProbability sigma calibration (NFL, sigma=13.5)', () => {
  // From the domain constants table: projected win rate for a favorite of N points.
  it.each([
    [3, 0.588],
    [7, 0.698],
    [10, 0.771],
    [14, 0.85],
  ])('a %i point favorite wins ~%s of the time', (spread, expected) => {
    expect(winProbability(spread, 13.5)).toBeCloseTo(expected, 2)
  })
})
