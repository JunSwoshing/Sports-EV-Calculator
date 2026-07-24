import { describe, expect, it } from 'vitest'
import {
  bootstrapCI,
  brierScore,
  calibrationCurve,
  clvFraction,
  logLoss,
  roi,
} from './metrics.ts'

describe('brierScore', () => {
  it('is 0 for perfect predictions', () => {
    expect(brierScore([1, 0, 1], [1, 0, 1])).toBe(0)
  })

  it('is 0.25 for all-0.5 predictions regardless of outcome', () => {
    expect(brierScore([0.5, 0.5, 0.5, 0.5], [1, 0, 1, 0])).toBeCloseTo(0.25, 12)
  })

  it('is 1 for maximally confident wrong predictions', () => {
    expect(brierScore([1, 0], [0, 1])).toBe(1)
  })

  it('throws on length mismatch and empty input', () => {
    expect(() => brierScore([0.5], [1, 0])).toThrow()
    expect(() => brierScore([], [])).toThrow()
  })
})

describe('logLoss', () => {
  it('equals ln(2) for all-0.5 predictions', () => {
    expect(logLoss([0.5, 0.5], [1, 0])).toBeCloseTo(Math.log(2), 12)
  })

  it('is near 0 for confident correct predictions', () => {
    expect(logLoss([0.999999, 0.000001], [1, 0])).toBeLessThan(1e-5)
  })

  it('clamps to avoid infinity on confident wrong predictions', () => {
    const ll = logLoss([1, 0], [0, 1])
    expect(Number.isFinite(ll)).toBe(true)
    expect(ll).toBeGreaterThan(30)
  })
})

describe('calibrationCurve', () => {
  it('reports observed rate per bin and p===1 lands in the last bin', () => {
    const probs = [0.05, 0.15, 0.95, 1.0]
    const outcomes = [0, 0, 1, 1]
    const bins = calibrationCurve(probs, outcomes, 10)
    expect(bins).toHaveLength(10)
    expect(bins[0].count).toBe(1)
    expect(bins[1].count).toBe(1)
    expect(bins[9].count).toBe(2) // 0.95 and 1.0
    expect(bins[9].observedRate).toBe(1)
    expect(bins[5].count).toBe(0)
    expect(Number.isNaN(bins[5].observedRate)).toBe(true)
  })

  it('a perfectly calibrated set has predictedMean ≈ observedRate', () => {
    // 1000 predictions at 0.7, exactly 700 winners.
    const probs = new Array(1000).fill(0.7)
    const outcomes = probs.map((_, i) => (i < 700 ? 1 : 0))
    const bins = calibrationCurve(probs, outcomes, 10)
    const bin = bins[7]
    expect(bin.predictedMean).toBeCloseTo(0.7, 12)
    expect(bin.observedRate).toBeCloseTo(0.7, 12)
  })
})

describe('roi', () => {
  it('is +100% when every even-money bet wins', () => {
    const bets = [
      { stake: 1, decimalOdds: 2, won: true },
      { stake: 1, decimalOdds: 2, won: true },
    ]
    expect(roi(bets).roi).toBeCloseTo(1, 12)
  })

  it('is -100% when every bet loses', () => {
    const bets = [
      { stake: 1, decimalOdds: 2, won: false },
      { stake: 3, decimalOdds: 1.5, won: false },
    ]
    expect(roi(bets).roi).toBeCloseTo(-1, 12)
  })

  it('nets to zero at fair odds with a break-even record', () => {
    // Bet +100 twice, win one lose one: +1 -1 = 0.
    const bets = [
      { stake: 1, decimalOdds: 2, won: true },
      { stake: 1, decimalOdds: 2, won: false },
    ]
    const r = roi(bets)
    expect(r.roi).toBeCloseTo(0, 12)
    expect(r.nBets).toBe(2)
  })

  it('handles no bets without dividing by zero', () => {
    expect(roi([]).roi).toBe(0)
  })
})

describe('clvFraction', () => {
  it('is positive when the bet price beats the close', () => {
    expect(clvFraction(2.1, 2.0)).toBeCloseTo(0.05, 12)
  })
  it('is negative when you bet into a worse-than-closing price', () => {
    expect(clvFraction(1.9, 2.0)).toBeCloseTo(-0.05, 12)
  })
})

describe('bootstrapCI', () => {
  it('brackets the point estimate and is reproducible with a fixed seed', () => {
    const data = Array.from({ length: 500 }, (_, i) => (i < 300 ? 1 : 0)) // mean 0.6
    const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length
    const a = bootstrapCI(data, mean, { seed: 42, iterations: 1000 })
    const b = bootstrapCI(data, mean, { seed: 42, iterations: 1000 })
    expect(a.point).toBeCloseTo(0.6, 12)
    expect(a.lo).toBeLessThan(a.point)
    expect(a.hi).toBeGreaterThan(a.point)
    expect(a.lo).toBe(b.lo) // deterministic
    expect(a.hi).toBe(b.hi)
  })

  it('handles empty input', () => {
    const ci = bootstrapCI([], () => 0)
    expect(Number.isNaN(ci.lo)).toBe(true)
  })
})
