// GENERATED from apps/shared/src/components/Charts.tsx. Edit it there, then run: node apps/shared/sync.mjs
import { useEffect, useMemo, useRef, useState } from "react";
import type { MouseEvent } from "react";
import { useT } from "../lib/i18n";
import { birr0 } from "../lib/money";

export interface Point { label: string; title?: string; inc: number; exp: number } // title: the full date, in the tooltip

function niceMax(v: number) {
  if (v <= 0) return 100_00;
  const exp = Math.pow(10, Math.floor(Math.log10(v)));
  const f = v / exp;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * exp;
}

const short = (santim: number) => {
  const b = santim / 100;
  return b >= 1_000_000 ? `${+(b / 1_000_000).toFixed(1)}M` : b >= 1000 ? `${+(b / 1000).toFixed(b >= 10_000 ? 0 : 1)}K` : `${Math.round(b)}`;
};

/** SEER owner chart: money in (solid green + area) vs money out (dashed red). Values in santim. */
export function InOutChart({ points, incLabel, expLabel }: { points: Point[]; incLabel: string; expLabel: string }) {
  const t = useT();
  const wrap = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [W, setW] = useState(900);
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(280, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const H = 290, L = 46, R = 12, T = 12, B = 30;
  const max = niceMax(Math.max(1, ...points.flatMap((p) => [p.inc, p.exp])));
  const n = points.length;
  const x = (i: number) => L + (n <= 1 ? (W - L - R) / 2 : (i * (W - L - R)) / (n - 1));
  const y = (v: number) => T + (H - T - B) - (v / max) * (H - T - B);

  const { inc, exp, area } = useMemo(() => {
    const path = (k: "inc" | "exp") => points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p[k]).toFixed(1)}`).join("");
    const incP = path("inc");
    return { inc: incP, exp: path("exp"), area: n ? `${incP}L${x(n - 1)},${y(0)}L${x(0)},${y(0)}Z` : "" };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [points, max, W]);

  const every = Math.max(1, Math.ceil(n / 12));
  const onMove = (e: MouseEvent<SVGRectElement>) => {
    const r = (e.target as SVGRectElement).getBoundingClientRect();
    const rel = ((e.clientX - r.left) / r.width) * (W - L - R);
    setHover(Math.max(0, Math.min(n - 1, Math.round((rel / (W - L - R)) * (n - 1)))));
  };
  const h = hover !== null ? points[hover] : null;
  const leftPct = hover !== null ? (x(hover) / W) * 100 : 0;

  return (
    <div>
      <div className="chart-wrap" ref={wrap}>
        <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${incLabel} / ${expLabel}`}>
          <defs>
            <linearGradient id="incFill" x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor="var(--revenue)" stopOpacity="0.28" />
              <stop offset="100%" stopColor="var(--revenue)" stopOpacity="0" />
            </linearGradient>
          </defs>
          {[0, 0.25, 0.5, 0.75, 1].map((f) => (
            <g key={f}>
              <line className="grid-line" x1={L} x2={W - R} y1={y(max * f)} y2={y(max * f)} />
              <text className="axis" x={L - 8} y={y(max * f) + 4} textAnchor="end">{short(max * f)}</text>
            </g>
          ))}
          {points.map((p, i) => i % every === 0 && (
            <text key={i} className="axis" x={x(i)} y={H - 8} textAnchor="middle">{p.label}</text>
          ))}
          <path d={area} fill="url(#incFill)" />
          <path className="line-exp" d={exp} vectorEffect="non-scaling-stroke" />
          <path className="line-inc" d={inc} vectorEffect="non-scaling-stroke" />
          {h && hover !== null && (
            <>
              <line className="cursor" x1={x(hover)} x2={x(hover)} y1={T} y2={H - B} vectorEffect="non-scaling-stroke" />
              <circle className="dot-exp" cx={x(hover)} cy={y(h.exp)} r="5" />
              <circle className="dot-inc" cx={x(hover)} cy={y(h.inc)} r="5" />
            </>
          )}
          <rect x={L} y={T} width={W - L - R} height={H - T - B} fill="transparent" style={{ cursor: "crosshair" }}
            onMouseMove={onMove} onMouseLeave={() => setHover(null)} />
        </svg>
        {h && (
          <div className="tooltip" style={{ top: 8, left: leftPct > 60 ? undefined : `calc(${leftPct}% + 16px)`, right: leftPct > 60 ? `calc(${100 - leftPct}% + 16px)` : undefined }}>
            <div className="tt-title">{h.title ?? h.label}</div>
            <div className="tt-row"><span className="sw inc" />{incLabel}<b>ETB {birr0(h.inc)}</b></div>
            <div className="tt-row"><span className="sw exp" />{expLabel}<b>ETB {birr0(h.exp)}</b></div>
            <div className="tt-row tt-net"><span>{t("Net")}</span><b className={h.inc - h.exp >= 0 ? "pos" : "neg"}>ETB {birr0(h.inc - h.exp)}</b></div>
          </div>
        )}
      </div>
      <div className="legend">
        <span><i className="sw inc" />{incLabel}</span>
        <span><i className="sw exp" />{expLabel}</span>
      </div>
    </div>
  );
}

/** SEER flow bar: two amounts side by side as a split bar. */
export function FlowBar({ a, b, aClass, bClass }: { a: number; b: number; aClass: string; bClass: string }) {
  const total = a + b || 1;
  return (
    <div className="flow-bar">
      <i className={aClass} style={{ width: `${(a / total) * 100}%` }} />
      <i className={bClass} style={{ width: `${(b / total) * 100}%` }} />
    </div>
  );
}
