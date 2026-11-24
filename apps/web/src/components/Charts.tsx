import { useState } from "react";
import { birr, birr0 } from "../lib/money";

export interface BarSeries { key: string; label: string; color: string }

/** Grouped bar chart (SVG, no dependencies). Values are santim. */
export function GroupedBars({ data, series, labelOf }: {
  data: Record<string, number | string>[];
  series: BarSeries[];
  labelOf: (row: Record<string, number | string>) => string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 900, H = 260, L = 56, B = 28, T = 10;
  const max = Math.max(1, ...data.flatMap((d) => series.map((s) => Number(d[s.key]) || 0)));
  const nice = niceMax(max);
  const plotW = W - L - 8, plotH = H - B - T;
  const groupW = plotW / Math.max(1, data.length);
  const barW = Math.max(2, Math.min(22, (groupW * 0.75) / series.length));
  const y = (v: number) => T + plotH - (v / nice) * plotH;
  const every = Math.ceil(data.length / 12);

  return (
    <div className="relative">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Buy versus sell chart">
        {[0, 0.25, 0.5, 0.75, 1].map((f) => (
          <g key={f}>
            <line x1={L} x2={W - 8} y1={y(nice * f)} y2={y(nice * f)} stroke="#e2e8f0" />
            <text x={L - 6} y={y(nice * f) + 4} textAnchor="end" fontSize="11" fill="#64748b">{birr0(nice * f)}</text>
          </g>
        ))}
        {data.map((d, i) => {
          const x0 = L + i * groupW + (groupW - barW * series.length) / 2;
          return (
            <g key={i} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
              <rect x={L + i * groupW} y={T} width={groupW} height={plotH} fill={hover === i ? "#f1f5f9" : "transparent"} />
              {series.map((s, j) => {
                const v = Number(d[s.key]) || 0;
                return <rect key={s.key} x={x0 + j * barW} y={y(v)} width={barW - 1} height={Math.max(0, T + plotH - y(v))} rx="2" fill={s.color} />;
              })}
              {i % every === 0 && (
                <text x={L + i * groupW + groupW / 2} y={H - 8} textAnchor="middle" fontSize="11" fill="#64748b">{labelOf(d)}</text>
              )}
            </g>
          );
        })}
      </svg>
      {hover !== null && data[hover] && (
        <div className="pointer-events-none absolute right-2 top-0 rounded-lg bg-slate-900/90 px-3 py-2 text-xs text-white">
          <div className="mb-1 font-semibold">{labelOf(data[hover])}</div>
          {series.map((s) => (
            <div key={s.key} className="flex items-center gap-2">
              <span className="h-2 w-2 rounded-sm" style={{ background: s.color }} />
              {s.label}: <b className="tabular-nums">{birr(Number(data[hover][s.key]) || 0)}</b>
            </div>
          ))}
        </div>
      )}
      <div className="mt-2 flex flex-wrap gap-4 text-xs text-slate-600">
        {series.map((s) => (
          <span key={s.key} className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: s.color }} />{s.label}</span>
        ))}
      </div>
    </div>
  );
}

/** Horizontal 100% split bar, e.g. Medicines vs Cosmetics revenue. */
export function SplitBar({ parts }: { parts: { label: string; value: number; color: string }[] }) {
  const total = parts.reduce((s, p) => s + p.value, 0) || 1;
  return (
    <div>
      <div className="flex h-4 overflow-hidden rounded-full bg-slate-100">
        {parts.map((p) => <div key={p.label} style={{ width: `${(p.value / total) * 100}%`, background: p.color }} />)}
      </div>
      <div className="mt-3 space-y-1.5">
        {parts.map((p) => (
          <div key={p.label} className="flex items-center justify-between text-sm">
            <span className="flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: p.color }} />{p.label}</span>
            <span className="tabular-nums"><b>{birr0(p.value)}</b> ETB · {Math.round((p.value / total) * 100)}%</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function niceMax(v: number) {
  const exp = Math.pow(10, Math.floor(Math.log10(v)));
  const f = v / exp;
  const n = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
  return n * exp;
}
