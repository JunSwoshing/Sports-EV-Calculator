import { useState, useMemo } from "react";

/* ---------- odds math ---------- */

const americanToDecimal = (a) => (a > 0 ? 1 + a / 100 : 1 + 100 / Math.abs(a));
const decimalToAmerican = (d) => (d >= 2 ? (d - 1) * 100 : -100 / (d - 1));

function toDecimal(raw, format) {
  const s = String(raw).trim();
  if (!s) return null;
  const n = parseFloat(s.replace(/[+,\s]/g, ""));
  if (!isFinite(n)) return null;
  if (format === "decimal") return n > 1 ? n : null;
  const neg = s.startsWith("-");
  const val = Math.abs(n);
  if (val < 100) return null;
  return americanToDecimal(neg ? -val : val);
}

function formatOdds(dec, format) {
  if (!dec || dec <= 1) return "—";
  if (format === "decimal") return dec.toFixed(3);
  const a = decimalToAmerican(dec);
  return (a > 0 ? "+" : "") + a.toFixed(0);
}

function devig(qs, method) {
  const total = qs.reduce((a, b) => a + b, 0);
  if (method === "additive") {
    const excess = (total - 1) / qs.length;
    return qs.map((q) => q - excess);
  }
  if (method === "power") {
    let lo = 0.2, hi = 20;
    const f = (k) => qs.reduce((a, q) => a + Math.pow(q, k), 0) - 1;
    for (let i = 0; i < 80; i++) {
      const mid = (lo + hi) / 2;
      if (f(mid) > 0) lo = mid; else hi = mid;
    }
    const k = (lo + hi) / 2;
    return qs.map((q) => Math.pow(q, k));
  }
  return qs.map((q) => q / total);
}

/* margin -> win probability. Final margins are near-normal around the
   true expected margin; sigma is the historical spread of that error. */
function erf(x) {
  const s = x < 0 ? -1 : 1;
  x = Math.abs(x);
  const a1 = 0.254829592, a2 = -0.284496736, a3 = 1.421413741,
        a4 = -1.453152027, a5 = 1.061405429, p = 0.3275911;
  const t = 1 / (1 + p * x);
  const y = 1 - ((((a5 * t + a4) * t + a3) * t + a2) * t + a1) * t * Math.exp(-x * x);
  return s * y;
}
const normCdf = (z) => 0.5 * (1 + erf(z / Math.SQRT2));

/* ---------- reference data ---------- */

const NFL = ["Arizona Cardinals","Atlanta Falcons","Baltimore Ravens","Buffalo Bills","Carolina Panthers","Chicago Bears","Cincinnati Bengals","Cleveland Browns","Dallas Cowboys","Denver Broncos","Detroit Lions","Green Bay Packers","Houston Texans","Indianapolis Colts","Jacksonville Jaguars","Kansas City Chiefs","Las Vegas Raiders","Los Angeles Chargers","Los Angeles Rams","Miami Dolphins","Minnesota Vikings","New England Patriots","New Orleans Saints","New York Giants","New York Jets","Philadelphia Eagles","Pittsburgh Steelers","San Francisco 49ers","Seattle Seahawks","Tampa Bay Buccaneers","Tennessee Titans","Washington Commanders"];

const NBA = ["Atlanta Hawks","Boston Celtics","Brooklyn Nets","Charlotte Hornets","Chicago Bulls","Cleveland Cavaliers","Dallas Mavericks","Denver Nuggets","Detroit Pistons","Golden State Warriors","Houston Rockets","Indiana Pacers","LA Clippers","Los Angeles Lakers","Memphis Grizzlies","Miami Heat","Milwaukee Bucks","Minnesota Timberwolves","New Orleans Pelicans","New York Knicks","Oklahoma City Thunder","Orlando Magic","Philadelphia 76ers","Phoenix Suns","Portland Trail Blazers","Sacramento Kings","San Antonio Spurs","Toronto Raptors","Utah Jazz","Washington Wizards"];

const LEAGUE_CFG = {
  nfl: { sigma: 13.5, hfa: 1.8, teams: NFL, unit: "points" },
  nba: { sigma: 12.0, hfa: 2.4, teams: NBA, unit: "points" },
  custom: { sigma: 13.5, hfa: 1.8, teams: null, unit: "points" },
};

/* Each unit's swing = points a 100-rated unit adds over a 50-rated (average) one.
   Ratios follow how much of team-strength variance each phase actually explains. */
const DEFAULT_UNITS = [
  { id: "off",   label: "Offense",        swing: 6.0 },
  { id: "def",   label: "Defense",        swing: 4.5 },
  { id: "st",    label: "Special teams",  swing: 1.0 },
  { id: "coach", label: "Coaching",       swing: 0.8 },
];

const METHODS = [
  { id: "multiplicative", label: "Proportional", hint: "Strips margin in proportion to each price. The default everywhere, but it shaves the favorite hardest and underrates short prices." },
  { id: "power", label: "Power", hint: "Raises each price to a common exponent until probabilities sum to 1. Accounts for books loading extra margin onto longshots." },
  { id: "additive", label: "Additive", hint: "Splits the margin evenly in absolute terms. Simple, but it badly distorts long prices." },
];

export default function EVCalculator() {
  const [league, setLeague] = useState("nfl");
  const [format, setFormat] = useState("american");
  const [source, setSource] = useState("model");
  const [method, setMethod] = useState("multiplicative");
  const [threeWay, setThreeWay] = useState(false);
  const [bankroll, setBankroll] = useState("1000");
  const [kellyFraction, setKellyFraction] = useState(0.25);
  const [showWeights, setShowWeights] = useState(false);

  const [units, setUnits] = useState(DEFAULT_UNITS);
  const [sigma, setSigma] = useState(13.5);
  const [homeSide, setHomeSide] = useState("neutral"); // "0" | "1" | "neutral"
  const [hfa, setHfa] = useState(1.8);
  const [situational, setSituational] = useState(0);

  const [rows, setRows] = useState([
    { name: "Los Angeles Rams", sharp: "-148", mine: "-140", prob: "57",
      r: { off: 90, def: 76, st: 55, coach: 88 } },
    { name: "San Francisco 49ers", sharp: "+124", mine: "+135", prob: "43",
      r: { off: 78, def: 70, st: 50, coach: 80 } },
    { name: "Draw", sharp: "+240", mine: "+250", prob: "0",
      r: { off: 50, def: 50, st: 50, coach: 50 } },
  ]);

  const teams = LEAGUE_CFG[league].teams;
  const isModel = source === "model" && !threeWay;
  const active = threeWay ? rows : rows.slice(0, 2);

  const update = (i, field, value) =>
    setRows((r) => r.map((row, idx) => (idx === i ? { ...row, [field]: value } : row)));

  const rate = (i, unitId, value) =>
    setRows((r) => r.map((row, idx) => (idx === i ? { ...row, r: { ...row.r, [unitId]: value } } : row)));

  const switchLeague = (l) => {
    setLeague(l);
    setSigma(LEAGUE_CFG[l].sigma);
    setHfa(LEAGUE_CFG[l].hfa);
  };

  /* ----- power model ----- */
  const model = useMemo(() => {
    const strength = (row) =>
      units.reduce((sum, u) => sum + ((row.r[u.id] ?? 50) - 50) * (u.swing / 50), 0);

    const s0 = strength(rows[0]);
    const s1 = strength(rows[1]);
    const home = homeSide === "0" ? hfa : homeSide === "1" ? -hfa : 0;
    const margin = s0 - s1 + home + (parseFloat(situational) || 0);
    const p0 = normCdf(margin / sigma);
    return { s0, s1, margin, p0, p1: 1 - p0 };
  }, [rows, units, homeSide, hfa, situational, sigma]);

  /* ----- market + EV ----- */
  const calc = useMemo(() => {
    const n = threeWay ? 3 : 2;
    const slice = rows.slice(0, n);

    let market = null;
    let hold = null;
    const decs = slice.map((r) => toDecimal(r.sharp, format));
    if (!decs.some((d) => !d)) {
      const qs = decs.map((d) => 1 / d);
      const t = qs.reduce((a, b) => a + b, 0);
      if (t > 1) { hold = t - 1; market = devig(qs, method); }
    }

    let fair = null;
    if (source === "sharp") fair = market;
    else if (isModel) fair = [model.p0, model.p1];
    else {
      const ps = slice.map((r) => parseFloat(r.prob));
      const sum = ps.reduce((a, b) => a + (isFinite(b) ? b : 0), 0);
      if (sum > 0 && !ps.some((p) => !isFinite(p) || p < 0)) fair = ps.map((p) => p / sum);
    }

    if (!fair) return { ready: false, market, hold };
    if (fair.some((p) => p <= 0 || p >= 1))
      return { ready: false, market, hold, warn: "That produced an impossible probability. Check the inputs." };

    const bank = parseFloat(bankroll) || 0;

    const out = slice.map((r, i) => {
      const p = fair[i];
      const dec = toDecimal(r.mine, format);
      const base = { name: r.name, p, market: market ? market[i] : null };
      if (!dec) return { ...base, ready: false };
      const breakeven = 1 / dec;
      const kelly = (p * dec - 1) / (dec - 1);
      return {
        ...base, dec, breakeven,
        ev: p * dec - 1,
        edge: p - breakeven,
        disagreement: market ? p - market[i] : null,
        kelly,
        stake: Math.max(0, kelly) * kellyFraction * bank,
        fairDec: 1 / p,
        ready: true,
      };
    });

    return { ready: true, hold, market, rows: out };
  }, [rows, format, source, method, threeWay, bankroll, kellyFraction, model, isModel]);

  const best = calc.ready ? calc.rows.filter((r) => r.ready).sort((a, b) => b.ev - a.ev)[0] : null;

  const pct = (x, d = 1) => (x == null ? "—" : (x * 100).toFixed(d) + "%");
  const signed = (x, d = 2) => (x == null ? "—" : (x >= 0 ? "+" : "") + (x * 100).toFixed(d) + "%");
  const pts = (x) => (x >= 0 ? "+" : "−") + Math.abs(x).toFixed(1);

  const Toggle = ({ options, value, onChange }) => (
    <div className="inline-flex rounded border border-slate-700 overflow-hidden">
      {options.map((o) => (
        <button key={o.id} onClick={() => onChange(o.id)}
          className={"px-3 py-1.5 text-xs uppercase tracking-widest transition-colors focus:outline-none focus:ring-1 focus:ring-amber-400 " +
            (value === o.id ? "bg-amber-400 text-slate-950 font-semibold" : "text-slate-400 hover:text-amber-200")}>
          {o.label}
        </button>
      ))}
    </div>
  );

  const input = "w-full bg-slate-900 border border-slate-700 rounded px-2 py-1.5 font-mono text-amber-100 text-sm focus:outline-none focus:border-amber-400 focus:ring-1 focus:ring-amber-400";
  const lbl = "block text-[10px] uppercase tracking-widest text-slate-500 mb-2";

  return (
    <div className="min-h-full bg-slate-950 text-amber-50 p-4 sm:p-8">
      <div className="max-w-5xl mx-auto">
        <header className="border-b border-slate-800 pb-5 mb-6">
          <div className="text-[10px] uppercase tracking-[0.35em] text-amber-400/70 mb-2">Moneyline · straight up</div>
          <h1 className="text-3xl sm:text-4xl font-bold tracking-tight">Expected value on the win</h1>
          <p className="text-slate-400 text-sm mt-2 max-w-2xl">
            Rate each phase of both teams, turn that into a win probability, and hold it up against
            what the market is charging. The gap between the two is the only thing worth betting on.
          </p>
        </header>

        <div className="grid lg:grid-cols-[290px_1fr] gap-6">
          <aside className="space-y-5">
            <div>
              <label className={lbl}>League</label>
              <Toggle options={[{ id: "nfl", label: "NFL" }, { id: "nba", label: "NBA" }, { id: "custom", label: "Other" }]}
                value={league} onChange={switchLeague} />
            </div>

            <div>
              <label className={lbl}>Odds format</label>
              <Toggle options={[{ id: "american", label: "American" }, { id: "decimal", label: "Decimal" }]}
                value={format} onChange={setFormat} />
            </div>

            <div>
              <label className={lbl}>Probability source</label>
              <Toggle options={[
                  { id: "model", label: "Model" },
                  { id: "sharp", label: "Market" },
                  { id: "manual", label: "Manual" },
                ]} value={source} onChange={setSource} />
              <p className="text-xs text-slate-500 mt-2 leading-relaxed">
                {source === "model"
                  ? "Win probability comes from your power ratings. The market line stays visible for comparison."
                  : source === "sharp"
                  ? "Win probability comes from a low-margin book's prices with the vig stripped out."
                  : "Enter win percentages directly. They're normalized to sum to 100%."}
              </p>
            </div>

            {source !== "manual" && (
              <div>
                <label className={lbl}>De-vig method</label>
                <div className="space-y-1">
                  {METHODS.map((m) => (
                    <button key={m.id} onClick={() => setMethod(m.id)}
                      className={"w-full text-left px-3 py-2 rounded border text-sm transition-colors focus:outline-none focus:ring-1 focus:ring-amber-400 " +
                        (method === m.id ? "border-amber-400 bg-amber-400/10 text-amber-200" : "border-slate-800 text-slate-400 hover:border-slate-600")}>
                      {m.label}
                    </button>
                  ))}
                </div>
                <p className="text-xs text-slate-500 mt-2 leading-relaxed">{METHODS.find((m) => m.id === method).hint}</p>
              </div>
            )}

            <div>
              <label className={lbl}>Market</label>
              <Toggle options={[{ id: "two", label: "2-way" }, { id: "three", label: "3-way" }]}
                value={threeWay ? "three" : "two"} onChange={(v) => setThreeWay(v === "three")} />
              <p className="text-xs text-slate-500 mt-2">
                {threeWay ? "The power model is 2-way only. Draws need a scoring model, not a margin model." : "NFL and NBA are 2-way. Use 3-way for soccer."}
              </p>
            </div>

            <div className="border-t border-slate-800 pt-5">
              <label className={lbl}>Bankroll</label>
              <input className={input} value={bankroll} onChange={(e) => setBankroll(e.target.value)} inputMode="decimal" />
              <label className={lbl + " mt-4"}>Kelly multiplier · {kellyFraction.toFixed(2)}×</label>
              <input type="range" min="0.05" max="1" step="0.05" value={kellyFraction}
                onChange={(e) => setKellyFraction(parseFloat(e.target.value))} className="w-full accent-amber-400" />
              <p className="text-xs text-slate-500 mt-2">Full Kelly maximizes growth but swings hard. Quarter Kelly is the common compromise.</p>
            </div>
          </aside>

          <main className="space-y-5">
            {/* ---------- power ratings ---------- */}
            {isModel && (
              <section className="border border-slate-800 rounded">
                <div className="flex items-baseline justify-between px-4 sm:px-5 py-3 border-b border-slate-800 bg-slate-900">
                  <h2 className="text-[10px] uppercase tracking-widest text-amber-400/80">Power ratings · 50 is league average</h2>
                  <button onClick={() => setShowWeights((s) => !s)}
                    className="text-[10px] uppercase tracking-widest text-slate-500 hover:text-amber-300 focus:outline-none focus:ring-1 focus:ring-amber-400 rounded px-1">
                    {showWeights ? "Hide weights" : "Edit weights"}
                  </button>
                </div>

                {showWeights && (
                  <div className="px-4 sm:px-5 py-4 border-b border-slate-800 bg-slate-900/40">
                    <p className="text-xs text-slate-500 mb-3 leading-relaxed">
                      Swing is how many points a perfect unit adds over an average one. The ratios are the weights —
                      offense carries about half of team strength, defense a bit over a third, the rest is small.
                    </p>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                      {units.map((u, ui) => (
                        <div key={u.id}>
                          <label className="block text-[10px] uppercase tracking-widest text-slate-500 mb-1">{u.label}</label>
                          <input className={input} type="number" step="0.1" value={u.swing}
                            onChange={(e) => setUnits((us) => us.map((x, i) => i === ui ? { ...x, swing: parseFloat(e.target.value) || 0 } : x))} />
                        </div>
                      ))}
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 mt-4">
                      <div>
                        <label className="block text-[10px] uppercase tracking-widest text-slate-500 mb-1">Margin sigma</label>
                        <input className={input} type="number" step="0.5" value={sigma}
                          onChange={(e) => setSigma(parseFloat(e.target.value) || 1)} />
                      </div>
                      <div>
                        <label className="block text-[10px] uppercase tracking-widest text-slate-500 mb-1">Home edge (pts)</label>
                        <input className={input} type="number" step="0.1" value={hfa}
                          onChange={(e) => setHfa(parseFloat(e.target.value) || 0)} />
                      </div>
                      <div>
                        <label className="block text-[10px] uppercase tracking-widest text-slate-500 mb-1">Situational (pts)</label>
                        <input className={input} type="number" step="0.5" value={situational}
                          onChange={(e) => setSituational(e.target.value)} />
                      </div>
                    </div>
                    <p className="text-xs text-slate-600 mt-3">
                      Sigma is the standard deviation of final margin around the projection — about 13.5 in the NFL,
                      12 in the NBA. Situational points are added to the first team: rest, travel, key injuries.
                    </p>
                  </div>
                )}

                <div className="px-4 sm:px-5 py-4">
                  <div className="mb-4">
                    <label className={lbl}>Home team</label>
                    <Toggle
                      options={[
                        { id: "0", label: rows[0].name.split(" ").slice(-1)[0] || "First" },
                        { id: "1", label: rows[1].name.split(" ").slice(-1)[0] || "Second" },
                        { id: "neutral", label: "Neutral" },
                      ]}
                      value={homeSide} onChange={setHomeSide} />
                  </div>

                  <div className="grid sm:grid-cols-2 gap-x-6 gap-y-4">
                    {[0, 1].map((i) => (
                      <div key={i} className="space-y-3">
                        <div className="flex items-baseline justify-between border-b border-slate-800 pb-2">
                          <span className="text-sm font-semibold tracking-tight truncate">{rows[i].name || "—"}</span>
                          <span className="font-mono text-xs text-amber-300">
                            {pts(i === 0 ? model.s0 : model.s1)}
                          </span>
                        </div>
                        {units.map((u) => (
                          <div key={u.id}>
                            <div className="flex justify-between text-xs mb-1">
                              <span className="text-slate-400">{u.label}</span>
                              <span className="font-mono text-slate-300">{rows[i].r[u.id]}</span>
                            </div>
                            <input type="range" min="0" max="100" step="1" value={rows[i].r[u.id]}
                              onChange={(e) => rate(i, u.id, parseInt(e.target.value, 10))}
                              className="w-full accent-amber-400" />
                          </div>
                        ))}
                      </div>
                    ))}
                  </div>

                  <div className="mt-5 pt-4 border-t border-slate-800 grid grid-cols-2 sm:grid-cols-4 gap-4">
                    <div>
                      <div className="text-[10px] uppercase tracking-widest text-slate-500">Model line</div>
                      <div className="font-mono text-amber-100 mt-1">
                        {Math.abs(model.margin) < 0.05 ? "Pick 'em" :
                          `${(model.margin > 0 ? rows[0].name : rows[1].name).split(" ").slice(-1)[0]} −${Math.abs(model.margin).toFixed(1)}`}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] uppercase tracking-widest text-slate-500">Model win %</div>
                      <div className="font-mono text-amber-100 mt-1">{pct(Math.max(model.p0, model.p1))}</div>
                    </div>
                    <div>
                      <div className="text-[10px] uppercase tracking-widest text-slate-500">Market fair %</div>
                      <div className="font-mono text-amber-100 mt-1">
                        {calc.market ? pct(Math.max(...calc.market)) : "—"}
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] uppercase tracking-widest text-slate-500">Disagreement</div>
                      <div className={"font-mono mt-1 " + (calc.market && Math.abs(model.p0 - calc.market[0]) > 0.03 ? "text-sky-300" : "text-slate-400")}>
                        {calc.market ? signed(Math.abs(model.p0 - calc.market[0]), 1) : "—"}
                      </div>
                    </div>
                  </div>
                </div>
              </section>
            )}

            {/* ---------- board ---------- */}
            <div className="overflow-x-auto border border-slate-800 rounded">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-slate-900 text-[10px] uppercase tracking-widest text-slate-500">
                    <th className="text-left font-normal px-3 py-2.5">Side</th>
                    {source !== "manual" && <th className="text-left font-normal px-3 py-2.5">Sharp price</th>}
                    {source === "manual" && <th className="text-left font-normal px-3 py-2.5">My win %</th>}
                    {isModel && <th className="text-left font-normal px-3 py-2.5">Market %</th>}
                    <th className="text-left font-normal px-3 py-2.5">{isModel ? "Model %" : "Fair %"}</th>
                    <th className="text-left font-normal px-3 py-2.5">My price</th>
                    <th className="text-left font-normal px-3 py-2.5">Breakeven %</th>
                    <th className="text-right font-normal px-3 py-2.5">EV</th>
                  </tr>
                </thead>
                <tbody>
                  {active.map((row, i) => {
                    const r = calc.ready ? calc.rows[i] : null;
                    const good = r?.ready && r.ev > 0;
                    const isDraw = threeWay && i === 2;
                    return (
                      <tr key={i} className={"border-t border-slate-800 " + (good ? "bg-sky-400/5" : "")}>
                        <td className="px-3 py-2">
                          {teams && !isDraw ? (
                            <select className={input + " min-w-[11rem]"}
                              value={teams.includes(row.name) ? row.name : ""}
                              onChange={(e) => update(i, "name", e.target.value)}>
                              <option value="">Pick a team…</option>
                              {teams.map((t) => <option key={t} value={t}>{t}</option>)}
                            </select>
                          ) : (
                            <input className={input + " min-w-[8rem]"} value={row.name}
                              onChange={(e) => update(i, "name", e.target.value)} />
                          )}
                        </td>
                        {source !== "manual" && (
                          <td className="px-3 py-2">
                            <input className={input + " w-24"} value={row.sharp}
                              onChange={(e) => update(i, "sharp", e.target.value)} />
                          </td>
                        )}
                        {source === "manual" && (
                          <td className="px-3 py-2">
                            <input className={input + " w-24"} value={row.prob} inputMode="decimal"
                              onChange={(e) => update(i, "prob", e.target.value)} />
                          </td>
                        )}
                        {isModel && (
                          <td className="px-3 py-2 font-mono text-slate-400">
                            {calc.market ? pct(calc.market[i]) : "—"}
                          </td>
                        )}
                        <td className="px-3 py-2 font-mono text-amber-300">{r ? pct(r.p) : "—"}</td>
                        <td className="px-3 py-2">
                          <input className={input + " w-24"} value={row.mine}
                            onChange={(e) => update(i, "mine", e.target.value)} />
                        </td>
                        <td className="px-3 py-2 font-mono text-slate-400">{r?.ready ? pct(r.breakeven) : "—"}</td>
                        <td className="px-3 py-2 text-right font-mono font-semibold">
                          {r?.ready ? <span className={good ? "text-sky-300" : "text-rose-400"}>{signed(r.ev)}</span> : "—"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <p className="text-xs text-slate-600">
              Loaded with the opening Week 1 line for Rams–49ers in Melbourne, posted in May 2026.
              Prices move constantly — pull current numbers before acting on anything here.
            </p>

            {calc.warn && (
              <div className="border border-rose-500/40 bg-rose-500/10 text-rose-200 text-sm rounded px-4 py-3">{calc.warn}</div>
            )}

            {best && best.ready && (
              <div className="border border-slate-800 rounded p-5 sm:p-6">
                <div className="flex flex-wrap items-end gap-6">
                  <div>
                    <div className="text-[10px] uppercase tracking-widest text-slate-500 mb-1">Best available side</div>
                    <div className="text-xl font-semibold tracking-tight">{best.name || "—"}</div>
                  </div>
                  <div>
                    <div className="text-[10px] uppercase tracking-widest text-slate-500 mb-1">Expected value per $100</div>
                    <div className={"font-mono text-4xl font-bold tracking-tight " + (best.ev > 0 ? "text-sky-300" : "text-rose-400")}>
                      {best.ev >= 0 ? "+" : "−"}${Math.abs(best.ev * 100).toFixed(2)}
                    </div>
                  </div>
                </div>

                <div className="mt-6">
                  <div className="relative h-9 bg-slate-900 rounded overflow-hidden border border-slate-800">
                    <div className={"absolute inset-y-0 left-0 " + (best.ev > 0 ? "bg-sky-400/25" : "bg-rose-400/20")}
                      style={{ width: `${Math.min(100, best.p * 100)}%` }} />
                    <div className="absolute inset-y-0 w-0.5 bg-amber-400" style={{ left: `${Math.min(100, best.breakeven * 100)}%` }} />
                  </div>
                  <div className="flex justify-between text-xs text-slate-500 mt-2 font-mono">
                    <span className="text-amber-300">fair {pct(best.p)}</span>
                    <span className={best.edge > 0 ? "text-sky-300" : "text-rose-400"}>edge {signed(best.edge)}</span>
                    <span>breakeven {pct(best.breakeven)}</span>
                  </div>
                </div>

                <dl className="grid grid-cols-2 sm:grid-cols-4 gap-px mt-6 bg-slate-800 border border-slate-800 rounded overflow-hidden">
                  {[
                    ["Fair price", formatOdds(best.fairDec, format)],
                    ["Book's hold", pct(calc.hold, 2)],
                    ["Full Kelly", best.kelly > 0 ? pct(best.kelly, 2) : "no bet"],
                    [`Stake at ${kellyFraction.toFixed(2)}×`, best.kelly > 0 ? "$" + best.stake.toFixed(2) : "$0.00"],
                  ].map(([k, v]) => (
                    <div key={k} className="bg-slate-950 px-3 py-3">
                      <dt className="text-[10px] uppercase tracking-widest text-slate-500">{k}</dt>
                      <dd className="font-mono text-amber-100 mt-1">{v}</dd>
                    </div>
                  ))}
                </dl>

                <p className="text-xs text-slate-500 mt-5 leading-relaxed">
                  {isModel && best.disagreement != null && Math.abs(best.disagreement) < 0.02
                    ? "Your model and the market are within two points of each other. That's agreement, not an edge — the EV here is just the price difference between books."
                    : best.ev > 0
                    ? "Positive expectation, if the probability driving it is right. When your model disagrees with the market by a lot, the market is usually the one that's right."
                    : "No side clears its breakeven price. Passing is the correct play."}
                </p>
              </div>
            )}
          </main>
        </div>
      </div>
    </div>
  );
}
