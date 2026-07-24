interface Bin {
  lo: number
  hi: number
  predictedMean: number | null // null (JSON) for empty bins
  observedRate: number | null
  count: number
}

/**
 * Reliability diagram: predicted probability (x) vs realized rate (y). Points on
 * the diagonal are perfectly calibrated. Dot size scales with sample count.
 */
export function CalibrationPlot({ bins }: { bins: Bin[] }) {
  const W = 288
  const H = 288
  const pad = 28
  const sx = (p: number) => pad + p * (W - 2 * pad)
  const sy = (p: number) => H - pad - p * (H - 2 * pad)
  const populated = bins.filter(
    (b): b is Bin & { predictedMean: number; observedRate: number } =>
      b.count > 0 && b.predictedMean != null && b.observedRate != null,
  )
  const maxCount = Math.max(...populated.map((b) => b.count), 1)

  return (
    <div className="border border-slate-800 rounded px-4 py-4">
      <h2 className="text-[10px] uppercase tracking-widest text-amber-400/80 mb-1">Calibration · model home-win prob</h2>
      <p className="text-[11px] text-slate-500 mb-3">On the diagonal = well-calibrated.</p>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Calibration reliability diagram">
        {/* grid */}
        {[0.25, 0.5, 0.75].map((g) => (
          <g key={g}>
            <line x1={sx(g)} y1={sy(0)} x2={sx(g)} y2={sy(1)} stroke="#1e293b" strokeWidth="1" />
            <line x1={sx(0)} y1={sy(g)} x2={sx(1)} y2={sy(g)} stroke="#1e293b" strokeWidth="1" />
          </g>
        ))}
        {/* perfect-calibration diagonal */}
        <line x1={sx(0)} y1={sy(0)} x2={sx(1)} y2={sy(1)} stroke="#475569" strokeWidth="1.5" strokeDasharray="4 3" />
        {/* axes */}
        <line x1={sx(0)} y1={sy(0)} x2={sx(1)} y2={sy(0)} stroke="#334155" strokeWidth="1" />
        <line x1={sx(0)} y1={sy(0)} x2={sx(0)} y2={sy(1)} stroke="#334155" strokeWidth="1" />
        {/* connecting path */}
        <polyline
          points={populated.map((b) => `${sx(b.predictedMean)},${sy(b.observedRate)}`).join(' ')}
          fill="none" stroke="#fbbf24" strokeWidth="1.5" opacity="0.5"
        />
        {/* points */}
        {populated.map((b, i) => (
          <circle key={i} cx={sx(b.predictedMean)} cy={sy(b.observedRate)}
            r={3 + 5 * Math.sqrt(b.count / maxCount)} fill="#fbbf24" opacity="0.85">
            <title>{`pred ${(b.predictedMean * 100).toFixed(0)}% → actual ${(b.observedRate * 100).toFixed(0)}% (n=${b.count})`}</title>
          </circle>
        ))}
        <text x={sx(0.5)} y={H - 6} textAnchor="middle" fill="#64748b" fontSize="10">predicted</text>
        <text x={10} y={sy(0.5)} textAnchor="middle" fill="#64748b" fontSize="10" transform={`rotate(-90 10 ${sy(0.5)})`}>actual</text>
      </svg>
    </div>
  )
}
