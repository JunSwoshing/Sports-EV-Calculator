export function americanToDecimal(american: number): number {
  if (!isFinite(american) || Math.abs(american) < 100) {
    throw new Error(`invalid American odds: ${american} (must satisfy |odds| >= 100)`)
  }
  return american > 0 ? 1 + american / 100 : 1 + 100 / Math.abs(american)
}

export function decimalToAmerican(decimal: number): number {
  if (!isFinite(decimal) || decimal <= 1) {
    throw new Error(`invalid decimal odds: ${decimal} (must be > 1)`)
  }
  return decimal >= 2 ? (decimal - 1) * 100 : -100 / (decimal - 1)
}

export function impliedProbability(decimal: number): number {
  return 1 / decimal
}

export type DevigMethod = 'proportional' | 'power' | 'additive'

function devigProportional(qs: number[]): number[] {
  const total = qs.reduce((a, b) => a + b, 0)
  return qs.map((q) => q / total)
}

function devigAdditive(qs: number[]): number[] {
  const total = qs.reduce((a, b) => a + b, 0)
  const excess = (total - 1) / qs.length
  return qs.map((q) => q - excess)
}

function devigPower(qs: number[]): number[] {
  let lo = 0.2
  let hi = 20
  const f = (k: number) => qs.reduce((a, q) => a + Math.pow(q, k), 0) - 1
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2
    if (f(mid) > 0) lo = mid
    else hi = mid
  }
  const k = (lo + hi) / 2
  const raw = qs.map((q) => Math.pow(q, k))
  const total = raw.reduce((a, b) => a + b, 0)
  return raw.map((p) => p / total)
}

/** De-vig a set of implied probabilities so they sum to exactly 1. */
export function devig(qs: number[], method: DevigMethod): number[] {
  if (method === 'additive') return devigAdditive(qs)
  if (method === 'power') return devigPower(qs)
  return devigProportional(qs)
}

/** EV per $1 staked, given true win probability p and decimal price. */
export function expectedValue(p: number, decimal: number): number {
  return p * decimal - 1
}

/** Kelly stake fraction. Returns <= 0 whenever EV <= 0. */
export function kelly(p: number, decimal: number): number {
  return (p * decimal - 1) / (decimal - 1)
}
