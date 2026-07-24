/**
 * Evaluation metrics for probabilistic predictions. Pure functions, no I/O.
 *
 * Outcomes are binary (1 = event happened, 0 = it didn't). Probabilities are the
 * predicted P(event). Confidence intervals come from a seeded bootstrap so runs
 * are reproducible.
 */

/** Mean squared error between predicted probability and outcome. Lower is better. */
export function brierScore(probs: number[], outcomes: number[]): number {
  assertPaired(probs, outcomes)
  let sum = 0
  for (let i = 0; i < probs.length; i++) sum += (probs[i] - outcomes[i]) ** 2
  return sum / probs.length
}

/** Mean negative log likelihood. Punishes confident wrong calls harder than Brier. */
export function logLoss(probs: number[], outcomes: number[], eps = 1e-15): number {
  assertPaired(probs, outcomes)
  let sum = 0
  for (let i = 0; i < probs.length; i++) {
    const p = Math.min(1 - eps, Math.max(eps, probs[i]))
    sum += outcomes[i] === 1 ? -Math.log(p) : -Math.log(1 - p)
  }
  return sum / probs.length
}

export interface CalibrationBin {
  lo: number
  hi: number
  predictedMean: number
  observedRate: number
  count: number
}

/**
 * Reliability curve: bucket predictions into `nBins` equal-width bins on [0,1]
 * and compare the mean prediction to the observed rate in each. A well-calibrated
 * model has predictedMean ≈ observedRate in every populated bin.
 */
export function calibrationCurve(probs: number[], outcomes: number[], nBins = 10): CalibrationBin[] {
  assertPaired(probs, outcomes)
  const sumP = new Array(nBins).fill(0)
  const sumY = new Array(nBins).fill(0)
  const n = new Array(nBins).fill(0)
  for (let i = 0; i < probs.length; i++) {
    let b = Math.floor(probs[i] * nBins)
    if (b === nBins) b = nBins - 1 // p === 1 lands in the last bin
    sumP[b] += probs[i]
    sumY[b] += outcomes[i]
    n[b] += 1
  }
  const bins: CalibrationBin[] = []
  for (let b = 0; b < nBins; b++) {
    bins.push({
      lo: b / nBins,
      hi: (b + 1) / nBins,
      predictedMean: n[b] > 0 ? sumP[b] / n[b] : NaN,
      observedRate: n[b] > 0 ? sumY[b] / n[b] : NaN,
      count: n[b],
    })
  }
  return bins
}

export interface Bet {
  stake: number
  decimalOdds: number
  won: boolean
}

export interface RoiResult {
  roi: number
  totalStaked: number
  totalReturn: number
  nBets: number
}

/** ROI = net profit / total staked. Return on a winning bet is stake*(odds-1); a loss is -stake. */
export function roi(bets: Bet[]): RoiResult {
  let staked = 0
  let profit = 0
  for (const b of bets) {
    staked += b.stake
    profit += b.won ? b.stake * (b.decimalOdds - 1) : -b.stake
  }
  return {
    roi: staked > 0 ? profit / staked : 0,
    totalStaked: staked,
    totalReturn: profit,
    nBets: bets.length,
  }
}

/**
 * Closing-line value as a fraction: (bet_decimal / closing_decimal) - 1.
 * Positive means the bet price beat the closing price. Requires a bet-time price
 * distinct from the close — undefined if you only have closing lines.
 */
export function clvFraction(betDecimal: number, closingDecimal: number): number {
  return betDecimal / closingDecimal - 1
}

export interface CI {
  point: number
  lo: number
  hi: number
}

/** Deterministic RNG (mulberry32) so bootstrap CIs are reproducible. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * Percentile bootstrap CI for a statistic computed over a set of items. Resamples
 * the items with replacement `iterations` times. `alpha` = 0.05 gives a 95% CI.
 */
export function bootstrapCI<T>(
  items: T[],
  statistic: (sample: T[]) => number,
  options: { iterations?: number; alpha?: number; seed?: number } = {},
): CI {
  const { iterations = 2000, alpha = 0.05, seed = 12345 } = options
  const n = items.length
  const point = statistic(items)
  if (n === 0) return { point, lo: NaN, hi: NaN }

  const rng = mulberry32(seed)
  const stats: number[] = new Array(iterations)
  const sample: T[] = new Array(n)
  for (let it = 0; it < iterations; it++) {
    for (let i = 0; i < n; i++) sample[i] = items[Math.floor(rng() * n)]
    stats[it] = statistic(sample)
  }
  stats.sort((a, b) => a - b)
  const lo = stats[Math.floor((alpha / 2) * iterations)]
  const hi = stats[Math.min(iterations - 1, Math.ceil((1 - alpha / 2) * iterations) - 1)]
  return { point, lo, hi }
}

function assertPaired(a: number[], b: number[]): void {
  if (a.length !== b.length) throw new Error(`length mismatch: ${a.length} vs ${b.length}`)
  if (a.length === 0) throw new Error('empty input')
}
