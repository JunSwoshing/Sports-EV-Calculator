/**
 * Walk-forward backtest driver.
 *
 * Reads the precomputed as-of dataset (eval/data/backtest.json), turns each
 * game's rating differential into a win probability with /core, de-vigs the
 * closing market line with /core, and scores the model against the market with
 * confidence intervals. Writes eval/data/results.json for the frontend.
 *
 * Leakage is guaranteed upstream: every row's ratings were built from strictly
 * prior data (asserted by data/test_ratings.py). This file only reads that data.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { americanToDecimal, devig, expectedValue, impliedProbability, kelly } from '../core/odds.ts'
import { winProbability } from '../core/probability.ts'
import {
  type Bet,
  type CalibrationBin,
  bootstrapCI,
  brierScore,
  calibrationCurve,
  logLoss,
  roi,
} from './metrics.ts'

const HERE = dirname(fileURLToPath(import.meta.url))

interface Game {
  game_id: string
  season: number
  week: number
  home_team: string
  away_team: string
  home_net_pts: number
  away_net_pts: number
  is_neutral_site: boolean
  closing_ml_home: number
  closing_ml_away: number
  actual_margin: number
  home_win: 0 | 1 | null
}

interface Dataset {
  params: { hfa: number; sigma: number; scale: number; walkforward_rmse: number }
  n_games: number
  games: Game[]
}

// Betting rules.
const EV_THRESHOLD = 0.02 // only bet when model edge clears 2% (noise guard)
const KELLY_MULTIPLIER = 0.25 // quarter Kelly
const WEEKLY_EXPOSURE_CAP = 0.5 // cap summed weekly stake — Sunday games are correlated

interface Scored extends Game {
  modelHomeProb: number
  marketHomeProb: number
  y: number // realized home win, 0/1 (ties excluded before this stage)
}

function scoreGames(games: Game[], hfa: number, sigma: number): Scored[] {
  const out: Scored[] = []
  for (const g of games) {
    if (g.home_win === null) continue // drop ties from probability scoring
    const margin = g.home_net_pts - g.away_net_pts + (g.is_neutral_site ? 0 : hfa)
    const modelHomeProb = winProbability(margin, sigma)

    const decHome = americanToDecimal(g.closing_ml_home)
    const decAway = americanToDecimal(g.closing_ml_away)
    const [marketHomeProb] = devig(
      [impliedProbability(decHome), impliedProbability(decAway)],
      'proportional',
    )
    out.push({ ...g, modelHomeProb, marketHomeProb, y: g.home_win })
  }
  return out
}

// ---- probability accuracy: model vs market -------------------------------

function accuracyReport(scored: Scored[]) {
  const modelP = scored.map((s) => s.modelHomeProb)
  const marketP = scored.map((s) => s.marketHomeProb)
  const y = scored.map((s) => s.y)

  const brierModel = brierScore(modelP, y)
  const brierMarket = brierScore(marketP, y)
  const llModel = logLoss(modelP, y)
  const llMarket = logLoss(marketP, y)

  // Paired game-level bootstrap on the model−market skill gap.
  const brierGap = bootstrapCI(
    scored,
    (s) => brierScore(s.map((x) => x.modelHomeProb), s.map((x) => x.y)) -
      brierScore(s.map((x) => x.marketHomeProb), s.map((x) => x.y)),
    { seed: 7 },
  )
  const llGap = bootstrapCI(
    scored,
    (s) => logLoss(s.map((x) => x.modelHomeProb), s.map((x) => x.y)) -
      logLoss(s.map((x) => x.marketHomeProb), s.map((x) => x.y)),
    { seed: 8 },
  )

  return { brierModel, brierMarket, llModel, llMarket, brierGap, llGap }
}

// ---- ROI: bet the model's edge into the closing line ---------------------

interface WeeklyBets {
  key: string
  bets: Bet[]
}

function buildBets(scored: Scored[]): { flat: WeeklyBets[]; kellyStaked: WeeklyBets[] } {
  const byWeek = new Map<string, Scored[]>()
  for (const s of scored) {
    const key = `${s.season}-${s.week}`
    ;(byWeek.get(key) ?? byWeek.set(key, []).get(key)!).push(s)
  }

  const flat: WeeklyBets[] = []
  const kellyStaked: WeeklyBets[] = []

  for (const [key, weekGames] of byWeek) {
    const flatBets: Bet[] = []
    const kBets: Bet[] = []
    let weekStake = 0
    const raw: { bet: Bet; stake: number }[] = []

    for (const s of weekGames) {
      // Evaluate both sides at their closing price; take the one with positive edge.
      const decHome = americanToDecimal(s.closing_ml_home)
      const decAway = americanToDecimal(s.closing_ml_away)
      const evHome = expectedValue(s.modelHomeProb, decHome)
      const evAway = expectedValue(1 - s.modelHomeProb, decAway)

      let side: { p: number; dec: number; won: boolean } | null = null
      if (evHome >= evAway && evHome > EV_THRESHOLD) {
        side = { p: s.modelHomeProb, dec: decHome, won: s.y === 1 }
      } else if (evAway > EV_THRESHOLD) {
        side = { p: 1 - s.modelHomeProb, dec: decAway, won: s.y === 0 }
      }
      if (!side) continue

      flatBets.push({ stake: 1, decimalOdds: side.dec, won: side.won })
      const f = Math.max(0, kelly(side.p, side.dec)) * KELLY_MULTIPLIER
      if (f > 0) {
        raw.push({ bet: { stake: f, decimalOdds: side.dec, won: side.won }, stake: f })
        weekStake += f
      }
    }

    // Cap summed weekly stake (correlated-bets pitfall): scale down if over cap.
    const scale = weekStake > WEEKLY_EXPOSURE_CAP ? WEEKLY_EXPOSURE_CAP / weekStake : 1
    for (const r of raw) kBets.push({ ...r.bet, stake: r.bet.stake * scale })

    if (flatBets.length) flat.push({ key, bets: flatBets })
    if (kBets.length) kellyStaked.push({ key, bets: kBets })
  }
  return { flat, kellyStaked }
}

function roiReport(weekly: WeeklyBets[]) {
  const allBets = weekly.flatMap((w) => w.bets)
  const point = roi(allBets)
  // Week-level block bootstrap: resample whole weeks to respect within-week
  // correlation (six Sunday games are not independent).
  const ci = bootstrapCI(weekly, (weeks) => roi(weeks.flatMap((w) => w.bets)).roi, {
    seed: 9,
    iterations: 3000,
  })
  return { ...point, roiLo: ci.lo, roiHi: ci.hi }
}

// ---- run -----------------------------------------------------------------

function signed(x: number, d = 2): string {
  return (x >= 0 ? '+' : '') + (x * 100).toFixed(d) + '%'
}

function main(): void {
  const data: Dataset = JSON.parse(readFileSync(join(HERE, 'data', 'backtest.json'), 'utf8'))
  const { hfa, sigma } = data.params
  const scored = scoreGames(data.games, hfa, sigma)

  const acc = accuracyReport(scored)
  const cal: CalibrationBin[] = calibrationCurve(scored.map((s) => s.modelHomeProb), scored.map((s) => s.y), 10)
  const { flat, kellyStaked } = buildBets(scored)
  const flatRoi = roiReport(flat)
  const kellyRoi = roiReport(kellyStaked)

  const seasons = [...new Set(scored.map((s) => s.season))].sort()

  // ---- console report ----
  const line = '─'.repeat(64)
  console.log(line)
  console.log(`WALK-FORWARD BACKTEST  ·  ${seasons[0]}–${seasons[seasons.length - 1]}  ·  ${scored.length} games`)
  console.log(line)
  console.log('\nPROBABILITY ACCURACY (lower is better)   model      market     gap [95% CI]')
  console.log(
    `  Brier score                            ${acc.brierModel.toFixed(4)}     ${acc.brierMarket.toFixed(4)}     ` +
      `${signed(acc.brierGap.point, 3)} [${signed(acc.brierGap.lo, 3)}, ${signed(acc.brierGap.hi, 3)}]`,
  )
  console.log(
    `  Log loss                               ${acc.llModel.toFixed(4)}     ${acc.llMarket.toFixed(4)}     ` +
      `${signed(acc.llGap.point, 3)} [${signed(acc.llGap.lo, 3)}, ${signed(acc.llGap.hi, 3)}]`,
  )
  console.log('  (positive gap = model WORSE than the de-vigged closing line)')

  console.log('\nCALIBRATION (model home-win prob vs realized rate)')
  console.log('  bin        pred    actual   n')
  for (const b of cal) {
    if (b.count === 0) continue
    console.log(
      `  ${b.lo.toFixed(1)}–${b.hi.toFixed(1)}    ${b.predictedMean.toFixed(3)}   ${b.observedRate.toFixed(3)}   ${b.count}`,
    )
  }

  console.log('\nCLOSING LINE VALUE')
  console.log('  N/A — dataset holds only CLOSING lines. CLV needs a bet-time price')
  console.log('  distinct from the close; comparing close-to-close is definitionally 0.')

  console.log('\nROI  (bet model edge >2% into the CLOSING line — pessimistic)')
  console.log(
    `  Flat stakes:      ${signed(flatRoi.roi)}  on ${flatRoi.nBets} bets  ` +
      `[95% CI ${signed(flatRoi.roiLo)}, ${signed(flatRoi.roiHi)}]`,
  )
  console.log(
    `  ¼-Kelly stakes:   ${signed(kellyRoi.roi)}  on ${kellyRoi.nBets} bets  ` +
      `[95% CI ${signed(kellyRoi.roiLo)}, ${signed(kellyRoi.roiHi)}]`,
  )
  console.log('  CI is a week-level block bootstrap (correlated Sunday games).')
  console.log(`\n  Walk-forward margin RMSE ${data.params.walkforward_rmse} (vs market ~13.2).`)
  console.log(line)

  // ---- persist for the frontend ----
  const results = {
    seasons,
    nGames: scored.length,
    accuracy: acc,
    calibration: cal,
    roi: { flat: flatRoi, kelly: kellyRoi, evThreshold: EV_THRESHOLD, kellyMultiplier: KELLY_MULTIPLIER },
    clv: null,
    params: data.params,
  }
  writeFileSync(join(HERE, 'data', 'results.json'), JSON.stringify(results, null, 2))
  console.log('\nWrote eval/data/results.json')
}

main()
