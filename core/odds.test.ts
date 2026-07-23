import { describe, expect, it } from 'vitest'
import { americanToDecimal, decimalToAmerican, devig, expectedValue, impliedProbability, kelly } from './odds.ts'

describe('americanToDecimal / decimalToAmerican round trip', () => {
  it.each([100, 110, 150, 200, 1000, -110, -150, -200, -1000])(
    'round-trips %i within 1e-9',
    (american) => {
      const decimal = americanToDecimal(american)
      const back = decimalToAmerican(decimal)
      expect(Math.abs(back - american)).toBeLessThan(1e-9)
    },
  )

  it('treats -100 and +100 as the same price (pick-em boundary is not sign-invertible)', () => {
    // Both -100 and +100 represent decimal 2.0 — even money has no canonical sign,
    // so decimalToAmerican(2.0) must pick one (here: +100) rather than round-tripping.
    expect(americanToDecimal(-100)).toBeCloseTo(americanToDecimal(100), 9)
    expect(decimalToAmerican(americanToDecimal(-100))).toBeCloseTo(100, 9)
  })
})

describe('American odds validation', () => {
  it.each([99, -99, 50, -1, 0])('rejects |odds| < 100 (%i) instead of coercing', (american) => {
    expect(() => americanToDecimal(american)).toThrow()
  })

  it('accepts the boundary values +100 and -100', () => {
    expect(americanToDecimal(100)).toBeCloseTo(2, 9)
    expect(americanToDecimal(-100)).toBeCloseTo(2, 9)
  })

  it.each([1, 0, -1, NaN, Infinity])('decimalToAmerican rejects invalid decimal odds (%s)', (decimal) => {
    expect(() => decimalToAmerican(decimal)).toThrow()
  })
})

describe('de-vig methods', () => {
  const qs = [impliedProbability(americanToDecimal(-1000)), impliedProbability(americanToDecimal(600))]

  it.each(['proportional', 'power', 'additive'] as const)('%s sums to 1', (method) => {
    const probs = devig(qs, method)
    const sum = probs.reduce((a, b) => a + b, 0)
    expect(sum).toBeCloseTo(1, 9)
  })

  it.each(['proportional', 'power', 'additive'] as const)('%s returns 0.5/0.5 for a no-vig +100/-100 line', (method) => {
    const noVigQs = [impliedProbability(americanToDecimal(100)), impliedProbability(americanToDecimal(-100))]
    const [pFav, pDog] = devig(noVigQs, method)
    expect(pFav).toBeCloseTo(0.5, 9)
    expect(pDog).toBeCloseTo(0.5, 9)
  })

  it('power gives the favorite a higher probability than proportional on a lopsided line', () => {
    const proportional = devig(qs, 'proportional')
    const power = devig(qs, 'power')
    // qs[0] is the -1000 favorite
    expect(power[0]).toBeGreaterThan(proportional[0])
  })
})

describe('kelly', () => {
  it('returns <= 0 when EV <= 0', () => {
    const cases: Array<[number, number]> = [
      [0.4, 2], // EV < 0
      [0.5, 2], // EV == 0
      [0.3, 1.5], // EV < 0
    ]
    for (const [p, decimal] of cases) {
      expect(expectedValue(p, decimal)).toBeLessThanOrEqual(0)
      expect(kelly(p, decimal)).toBeLessThanOrEqual(0)
    }
  })

  it('returns > 0 when EV > 0', () => {
    expect(expectedValue(0.6, 2)).toBeGreaterThan(0)
    expect(kelly(0.6, 2)).toBeGreaterThan(0)
  })
})
