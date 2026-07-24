import { useMemo, useState } from 'react'
import {
  americanToDecimal,
  decimalToAmerican,
  devig,
  expectedValue,
  impliedProbability,
  kelly,
  type DevigMethod,
} from '@core/odds.ts'
import { winProbability } from '@core/probability.ts'
import ratingsData from './data/ratings.json'
import backtest from './data/backtest.json'
import { CalibrationPlot } from './CalibrationPlot.tsx'
import { Verdict } from './Verdict.tsx'

/* ---------- team metadata ---------- */

const TEAM_NAMES: Record<string, string> = {
  ARI: 'Arizona Cardinals', ATL: 'Atlanta Falcons', BAL: 'Baltimore Ravens',
  BUF: 'Buffalo Bills', CAR: 'Carolina Panthers', CHI: 'Chicago Bears',
  CIN: 'Cincinnati Bengals', CLE: 'Cleveland Browns', DAL: 'Dallas Cowboys',
  DEN: 'Denver Broncos', DET: 'Detroit Lions', GB: 'Green Bay Packers',
  HOU: 'Houston Texans', IND: 'Indianapolis Colts', JAX: 'Jacksonville Jaguars',
  KC: 'Kansas City Chiefs', LA: 'Los Angeles Rams', LAC: 'Los Angeles Chargers',
  LV: 'Las Vegas Raiders', MIA: 'Miami Dolphins', MIN: 'Minnesota Vikings',
  NE: 'New England Patriots', NO: 'New Orleans Saints', NYG: 'New York Giants',
  NYJ: 'New York Jets', PHI: 'Philadelphia Eagles', PIT: 'Pittsburgh Steelers',
  SEA: 'Seattle Seahawks', SF: 'San Francisco 49ers', TB: 'Tampa Bay Buccaneers',
  TEN: 'Tennessee Titans', WAS: 'Washington Commanders',
}

interface TeamRating {
  team: string
  net_pts: number
  off_pts: number
  def_pts: number
  st_pts: number
  games_played: number
}

const RATINGS = ratingsData.teams as TeamRating[]
const BY_TEAM = new Map(RATINGS.map((t) => [t.team, t]))
const { hfa: HFA, sigma: SIGMA, season: SEASON, through_week: THROUGH_WEEK } = ratingsData

const METHODS: { id: DevigMethod; label: string; hint: string }[] = [
  { id: 'proportional', label: 'Proportional', hint: 'Strips margin in proportion to each price. The default everywhere.' },
  { id: 'power', label: 'Power', hint: 'Raises each price to a common exponent until probabilities sum to 1.' },
  { id: 'additive', label: 'Additive', hint: 'Splits the margin evenly in absolute terms. Distorts long prices.' },
]

/* ---------- odds input parsing (wraps /core, which throws on bad input) ---------- */

function parseToDecimal(raw: string, format: 'american' | 'decimal'): number | null {
  const s = raw.trim()
  if (!s) return null
  const n = parseFloat(s.replace(/[+,\s]/g, ''))
  if (!isFinite(n)) return null
  if (format === 'decimal') return n > 1 ? n : null
  const val = s.startsWith('-') ? -Math.abs(n) : Math.abs(n)
  try {
    return americanToDecimal(val)
  } catch {
    return null
  }
}

function formatOdds(dec: number, format: 'american' | 'decimal'): string {
  if (!dec || dec <= 1) return '—'
  if (format === 'decimal') return dec.toFixed(3)
  const a = decimalToAmerican(dec)
  return (a > 0 ? '+' : '') + a.toFixed(0)
}

const pct = (x: number | null, d = 1) => (x == null || !isFinite(x) ? '—' : (x * 100).toFixed(d) + '%')
const signed = (x: number | null, d = 2) => (x == null || !isFinite(x) ? '—' : (x >= 0 ? '+' : '') + (x * 100).toFixed(d) + '%')
const pts = (x: number) => (x >= 0 ? '+' : '−') + Math.abs(x).toFixed(1)

/* ---------- component ---------- */

export default function EVCalculator() {
  const [format, setFormat] = useState<'american' | 'decimal'>('american')
  const [method, setMethod] = useState<DevigMethod>('proportional')
  const [homeAbbr, setHomeAbbr] = useState('SEA')
  const [awayAbbr, setAwayAbbr] = useState('LA')
  const [homeField, setHomeField] = useState(true)
  const [homeAdj, setHomeAdj] = useState(0)
  const [awayAdj, setAwayAdj] = useState(0)
  const [homePrice, setHomePrice] = useState('-135')
  const [awayPrice, setAwayPrice] = useState('+115')
  const [myHomePrice, setMyHomePrice] = useState('-130')
  const [myAwayPrice, setMyAwayPrice] = useState('+120')
  const [bankroll, setBankroll] = useState('1000')
  const [kellyFraction, setKellyFraction] = useState(0.25)

  const home = BY_TEAM.get(homeAbbr)
  const away = BY_TEAM.get(awayAbbr)

  /* ----- model: data ratings (+ manual override) -> margin -> win prob ----- */
  const model = useMemo(() => {
    if (!home || !away) return null
    const homeStrength = home.net_pts + homeAdj
    const awayStrength = away.net_pts + awayAdj
    const margin = homeStrength - awayStrength + (homeField ? HFA : 0)
    const pHome = winProbability(margin, SIGMA)
    return { margin, pHome, pAway: 1 - pHome, homeStrength, awayStrength }
  }, [home, away, homeAdj, awayAdj, homeField])

  /* ----- market: de-vig closing prices ----- */
  const market = useMemo(() => {
    const dh = parseToDecimal(homePrice, format)
    const da = parseToDecimal(awayPrice, format)
    if (!dh || !da) return null
    const qs = [impliedProbability(dh), impliedProbability(da)]
    const hold = qs[0] + qs[1] - 1
    const [pHome, pAway] = devig(qs, method)
    return { pHome, pAway, hold }
  }, [homePrice, awayPrice, format, method])

  /* ----- EV vs my price, both sides ----- */
  const bets = useMemo(() => {
    if (!model) return null
    const bank = parseFloat(bankroll) || 0
    const build = (p: number, priceRaw: string, name: string) => {
      const dec = parseToDecimal(priceRaw, format)
      if (!dec) return { name, ready: false as const }
      const k = kelly(p, dec)
      return {
        name,
        ready: true as const,
        dec,
        p,
        breakeven: 1 / dec,
        ev: expectedValue(p, dec),
        edge: p - 1 / dec,
        kelly: k,
        stake: Math.max(0, k) * kellyFraction * bank,
        fairDec: 1 / p,
      }
    }
    return [
      build(model.pHome, myHomePrice, TEAM_NAMES[homeAbbr] ?? homeAbbr),
      build(model.pAway, myAwayPrice, TEAM_NAMES[awayAbbr] ?? awayAbbr),
    ]
  }, [model, myHomePrice, myAwayPrice, format, bankroll, kellyFraction, homeAbbr, awayAbbr])

  const best = bets?.filter((b) => b.ready).sort((a, b) => (b.ready && a.ready ? b.ev - a.ev : 0))[0]
  const disagreement = model && market ? model.pHome - market.pHome : null

  const teamOptions = [...RATINGS].sort((a, b) =>
    (TEAM_NAMES[a.team] ?? a.team).localeCompare(TEAM_NAMES[b.team] ?? b.team),
  )

  const input =
    'w-full bg-slate-900 border border-slate-700 rounded px-2 py-1.5 font-mono text-amber-100 text-sm focus:outline-none focus:border-amber-400 focus:ring-1 focus:ring-amber-400'
  const lbl = 'block text-[10px] uppercase tracking-widest text-slate-500 mb-2'

  const Toggle = <T extends string>({ options, value, onChange }: {
    options: { id: T; label: string }[]; value: T; onChange: (v: T) => void
  }) => (
    <div className="inline-flex rounded border border-slate-700 overflow-hidden">
      {options.map((o) => (
        <button key={o.id} onClick={() => onChange(o.id)}
          className={'px-3 py-1.5 text-xs uppercase tracking-widest transition-colors focus:outline-none focus:ring-1 focus:ring-amber-400 ' +
            (value === o.id ? 'bg-amber-400 text-slate-950 font-semibold' : 'text-slate-400 hover:text-amber-200')}>
          {o.label}
        </button>
      ))}
    </div>
  )

  const TeamPanel = ({ side, abbr, setAbbr, adj, setAdj }: {
    side: string; abbr: string; setAbbr: (v: string) => void; adj: number; setAdj: (v: number) => void
  }) => {
    const r = BY_TEAM.get(abbr)
    return (
      <div className="space-y-3">
        <div className="text-[10px] uppercase tracking-widest text-slate-500">{side}</div>
        <select className={input} value={abbr} onChange={(e) => setAbbr(e.target.value)}>
          {teamOptions.map((t) => (
            <option key={t.team} value={t.team}>{TEAM_NAMES[t.team] ?? t.team}</option>
          ))}
        </select>
        {r && (
          <div className="grid grid-cols-4 gap-2 text-center">
            {[['Net', r.net_pts], ['Off', r.off_pts], ['Def', r.def_pts], ['ST', r.st_pts]].map(([k, v]) => (
              <div key={k as string} className="bg-slate-900/60 rounded py-1.5">
                <div className="text-[9px] uppercase tracking-widest text-slate-600">{k}</div>
                <div className="font-mono text-xs text-amber-200">{pts(v as number)}</div>
              </div>
            ))}
          </div>
        )}
        <div>
          <label className="flex justify-between text-[10px] uppercase tracking-widest text-slate-500 mb-1">
            <span>Manual override</span><span className="text-amber-300 font-mono">{pts(adj)}</span>
          </label>
          <input type="range" min="-10" max="10" step="0.5" value={adj}
            onChange={(e) => setAdj(parseFloat(e.target.value))} className="w-full accent-amber-400" />
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-full bg-slate-950 text-amber-50 p-4 sm:p-8">
      <div className="max-w-5xl mx-auto">
        <header className="border-b border-slate-800 pb-5 mb-6">
          <div className="text-[10px] uppercase tracking-[0.35em] text-amber-400/70 mb-2">NFL moneyline · straight up</div>
          <h1 className="text-3xl sm:text-4xl font-bold tracking-tight">Expected value on the win</h1>
          <p className="text-slate-400 text-sm mt-2 max-w-2xl">
            Team ratings come from {SEASON} play-by-play EPA (through week {THROUGH_WEEK}), opponent-adjusted
            and regressed. The model turns them into a win probability and holds it against the de-vigged market.
            It is <span className="text-amber-200">well-calibrated but does not beat the closing line</span> —
            see the backtest below.
          </p>
        </header>

        <div className="grid lg:grid-cols-[1fr_320px] gap-6">
          <main className="space-y-5">
            {/* matchup */}
            <section className="border border-slate-800 rounded">
              <div className="flex items-baseline justify-between px-4 sm:px-5 py-3 border-b border-slate-800 bg-slate-900">
                <h2 className="text-[10px] uppercase tracking-widest text-amber-400/80">Matchup · ratings in points vs league average</h2>
                <div className="flex gap-2">
                  <Toggle options={[{ id: 'american', label: 'American' }, { id: 'decimal', label: 'Decimal' }]} value={format} onChange={setFormat} />
                </div>
              </div>
              <div className="px-4 sm:px-5 py-4">
                <div className="grid sm:grid-cols-2 gap-x-6 gap-y-4">
                  <TeamPanel side="Away" abbr={awayAbbr} setAbbr={setAwayAbbr} adj={awayAdj} setAdj={setAwayAdj} />
                  <TeamPanel side="Home" abbr={homeAbbr} setAbbr={setHomeAbbr} adj={homeAdj} setAdj={setHomeAdj} />
                </div>
                <div className="mt-4 pt-4 border-t border-slate-800 flex flex-wrap items-center gap-4">
                  <label className="flex items-center gap-2 text-xs text-slate-400">
                    <input type="checkbox" checked={homeField} onChange={(e) => setHomeField(e.target.checked)} className="accent-amber-400" />
                    Home field (+{HFA.toFixed(1)} pts)
                  </label>
                  {model && (
                    <div className="font-mono text-sm text-amber-100">
                      Model line: {Math.abs(model.margin) < 0.05 ? "Pick 'em" :
                        `${(model.margin > 0 ? homeAbbr : awayAbbr)} −${Math.abs(model.margin).toFixed(1)}`}
                    </div>
                  )}
                </div>
              </div>
            </section>

            {/* model vs market */}
            <section className="border border-slate-800 rounded">
              <div className="px-4 sm:px-5 py-3 border-b border-slate-800 bg-slate-900">
                <h2 className="text-[10px] uppercase tracking-widest text-amber-400/80">Model vs market · enter the sharp closing price</h2>
              </div>
              <div className="px-4 sm:px-5 py-4">
                <div className="grid grid-cols-[1fr_auto_auto] gap-3 items-center mb-3">
                  <div />
                  <div className="text-[10px] uppercase tracking-widest text-slate-500 text-right w-28">Closing price</div>
                  <div className="text-[10px] uppercase tracking-widest text-slate-500 text-right w-28">My price</div>
                </div>
                {[
                  { name: TEAM_NAMES[awayAbbr] ?? awayAbbr, p: model?.pAway, m: market?.pAway, price: awayPrice, setPrice: setAwayPrice, myPrice: myAwayPrice, setMyPrice: setMyAwayPrice },
                  { name: TEAM_NAMES[homeAbbr] ?? homeAbbr, p: model?.pHome, m: market?.pHome, price: homePrice, setPrice: setHomePrice, myPrice: myHomePrice, setMyPrice: setMyHomePrice },
                ].map((row) => (
                  <div key={row.name} className="grid grid-cols-[1fr_auto_auto] gap-3 items-center py-2 border-t border-slate-800">
                    <div className="text-sm font-semibold truncate">{row.name}</div>
                    <input className={input + ' w-28'} value={row.price} onChange={(e) => row.setPrice(e.target.value)} />
                    <input className={input + ' w-28'} value={row.myPrice} onChange={(e) => row.setMyPrice(e.target.value)} />
                  </div>
                ))}

                <div className="grid grid-cols-3 gap-px mt-5 bg-slate-800 border border-slate-800 rounded overflow-hidden">
                  {[
                    ['Model win %', pct(model?.pHome ?? null)],
                    ['Market fair %', pct(market?.pHome ?? null)],
                    ['Disagreement', signed(disagreement, 1)],
                  ].map(([k, v], i) => (
                    <div key={k} className="bg-slate-950 px-3 py-3">
                      <div className="text-[10px] uppercase tracking-widest text-slate-500">{k} {i < 2 ? '(home)' : ''}</div>
                      <div className={'font-mono mt-1 ' + (i === 2 && disagreement != null && Math.abs(disagreement) > 0.03 ? 'text-sky-300' : 'text-amber-100')}>{v}</div>
                    </div>
                  ))}
                </div>
                {market && (
                  <p className="text-[11px] text-slate-600 mt-2 font-mono">Book hold: {pct(market.hold, 2)} · de-vig: {method}</p>
                )}
              </div>
            </section>

            {/* de-vig method + best bet */}
            <div className="flex flex-wrap gap-2">
              {METHODS.map((m) => (
                <button key={m.id} onClick={() => setMethod(m.id)}
                  className={'px-3 py-1.5 rounded border text-xs transition-colors focus:outline-none focus:ring-1 focus:ring-amber-400 ' +
                    (method === m.id ? 'border-amber-400 bg-amber-400/10 text-amber-200' : 'border-slate-800 text-slate-400 hover:border-slate-600')}>
                  {m.label}
                </button>
              ))}
            </div>

            {best && best.ready && (
              <div className="border border-slate-800 rounded p-5 sm:p-6">
                <div className="flex flex-wrap items-end gap-6">
                  <div>
                    <div className="text-[10px] uppercase tracking-widest text-slate-500 mb-1">Best side by model EV</div>
                    <div className="text-xl font-semibold tracking-tight">{best.name}</div>
                  </div>
                  <div>
                    <div className="text-[10px] uppercase tracking-widest text-slate-500 mb-1">EV per $100</div>
                    <div className={'font-mono text-4xl font-bold tracking-tight ' + (best.ev > 0 ? 'text-sky-300' : 'text-rose-400')}>
                      {best.ev >= 0 ? '+' : '−'}${Math.abs(best.ev * 100).toFixed(2)}
                    </div>
                  </div>
                </div>
                <dl className="grid grid-cols-2 sm:grid-cols-4 gap-px mt-6 bg-slate-800 border border-slate-800 rounded overflow-hidden">
                  {[
                    ['Fair price', formatOdds(best.fairDec, format)],
                    ['Breakeven', pct(best.breakeven)],
                    ['Full Kelly', best.kelly > 0 ? pct(best.kelly, 2) : 'no bet'],
                    [`Stake at ${kellyFraction.toFixed(2)}×`, best.kelly > 0 ? '$' + best.stake.toFixed(2) : '$0.00'],
                  ].map(([k, v]) => (
                    <div key={k} className="bg-slate-950 px-3 py-3">
                      <dt className="text-[10px] uppercase tracking-widest text-slate-500">{k}</dt>
                      <dd className="font-mono text-amber-100 mt-1">{v}</dd>
                    </div>
                  ))}
                </dl>
                <p className="text-xs text-slate-500 mt-5 leading-relaxed">
                  {best.ev > 0
                    ? 'Positive model EV — but the backtest shows these disagreements lose money into the closing line. Treat with heavy skepticism.'
                    : 'No positive-EV side. Passing is correct.'}
                </p>
              </div>
            )}
          </main>

          {/* sidebar: staking + backtest verdict */}
          <aside className="space-y-5">
            <div className="border border-slate-800 rounded px-4 py-4">
              <label className={lbl}>Bankroll</label>
              <input className={input} value={bankroll} onChange={(e) => setBankroll(e.target.value)} inputMode="decimal" />
              <label className={lbl + ' mt-4'}>Kelly multiplier · {kellyFraction.toFixed(2)}×</label>
              <input type="range" min="0.05" max="1" step="0.05" value={kellyFraction}
                onChange={(e) => setKellyFraction(parseFloat(e.target.value))} className="w-full accent-amber-400" />
              <p className="text-xs text-slate-500 mt-2">Quarter Kelly is the common compromise between growth and variance.</p>
            </div>

            <Verdict backtest={backtest} />
            <CalibrationPlot bins={backtest.calibration} />
          </aside>
        </div>

        <footer className="border-t border-slate-800 mt-8 pt-4 text-xs text-slate-600">
          Ratings from nflverse EPA, {SEASON} season. Math from a unit-tested <code className="text-slate-500">/core</code> library,
          validated by a 20-season walk-forward backtest. Not betting advice.
        </footer>
      </div>
    </div>
  )
}
