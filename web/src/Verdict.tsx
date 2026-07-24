interface Backtest {
  seasons: number[]
  nGames: number
  accuracy: {
    brierModel: number
    brierMarket: number
    llModel: number
    llMarket: number
    brierGap: { point: number; lo: number; hi: number }
  }
  roi: {
    flat: { roi: number; nBets: number; roiLo: number; roiHi: number }
    kelly: { roi: number; nBets: number; roiLo: number; roiHi: number }
  }
}

const p2 = (x: number) => (x >= 0 ? '+' : '') + (x * 100).toFixed(2) + '%'

/**
 * The honest headline: the model is well-calibrated but loses to the market, and
 * betting its disagreements loses money. This panel states that plainly.
 */
export function Verdict({ backtest }: { backtest: Backtest }) {
  const { accuracy: a, roi, seasons, nGames } = backtest
  const beatsMarket = a.brierGap.hi < 0 // model better only if the whole CI is below 0

  return (
    <div className="border border-slate-800 rounded px-4 py-4">
      <h2 className="text-[10px] uppercase tracking-widest text-amber-400/80 mb-1">Backtest verdict</h2>
      <p className="text-[11px] text-slate-500 mb-3">
        {seasons[0]}–{seasons[seasons.length - 1]}, {nGames.toLocaleString()} games, strict walk-forward.
      </p>

      <div className={'rounded px-3 py-2 mb-3 text-sm font-semibold ' +
        (beatsMarket ? 'bg-sky-400/10 text-sky-300' : 'bg-rose-400/10 text-rose-300')}>
        {beatsMarket ? 'Beats the closing line' : 'Does not beat the closing line'}
      </div>

      <dl className="space-y-2 text-xs">
        <Row label="Brier (model)" value={a.brierModel.toFixed(4)} />
        <Row label="Brier (market)" value={a.brierMarket.toFixed(4)} good />
        <Row label="Gap [95% CI]"
          value={`${p2(a.brierGap.point)} [${p2(a.brierGap.lo)}, ${p2(a.brierGap.hi)}]`}
          note="positive = model worse" />
        <div className="border-t border-slate-800 my-2" />
        <Row label="ROI, flat [95% CI]"
          value={`${p2(roi.flat.roi)} [${p2(roi.flat.roiLo)}, ${p2(roi.flat.roiHi)}]`} bad={roi.flat.roi < 0} />
        <Row label="ROI, ¼-Kelly"
          value={`${p2(roi.kelly.roi)} on ${roi.kelly.nBets.toLocaleString()} bets`} bad={roi.kelly.roi < 0} />
        <Row label="CLV" value="N/A" note="only closing lines cached" />
      </dl>

      <p className="text-[11px] text-slate-500 mt-3 leading-relaxed">
        The model is honest about its uncertainty (see calibration) but carries less information than the market.
        Its &ldquo;edges&rdquo; are disagreements, not value — and they lose money into the close.
      </p>
    </div>
  )
}

function Row({ label, value, note, good, bad }: {
  label: string; value: string; note?: string; good?: boolean; bad?: boolean
}) {
  return (
    <div className="flex items-baseline justify-between gap-2">
      <dt className="text-slate-500">{label}</dt>
      <dd className={'font-mono text-right ' + (good ? 'text-sky-300' : bad ? 'text-rose-300' : 'text-amber-100')}>
        {value}
        {note && <span className="block text-[9px] text-slate-600 normal-case">{note}</span>}
      </dd>
    </div>
  )
}
