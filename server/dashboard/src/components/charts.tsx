import { useState } from "react";
import { pct, pts } from "../format";

// Dependency-free SVG charts (responsive via viewBox). Colors come from CSS variables.

export function Donut({ awarded, retained }: { awarded: number; retained: number }) {
  const total = awarded + retained;
  // Only meaningful when both parts are non-negative (retained < 0 means payout > 100%).
  if (awarded < 0 || retained < 0 || total <= 0) {
    return (
      <div className="chart-empty">
        {total <= 0 ? "No bids in this period." : `Awarded exceeds bids (retained ${pts(retained)}): a split chart does not apply.`}
      </div>
    );
  }
  const r = 60;
  const c = 2 * Math.PI * r;
  const a = (awarded / total) * c;
  return (
    <figure className="donut">
      <svg viewBox="0 0 160 160" role="img" aria-label={`Awarded ${pts(awarded)}, retained ${pts(retained)}`}>
        <circle cx="80" cy="80" r={r} className="donut__retained" strokeWidth="22" fill="none" />
        <circle cx="80" cy="80" r={r} className="donut__awarded" strokeWidth="22" fill="none" strokeDasharray={`${a} ${c - a}`} transform="rotate(-90 80 80)" />
        <text x="80" y="76" textAnchor="middle" className="donut__pct">
          {pct((awarded / total) * 100)}
        </text>
        <text x="80" y="96" textAnchor="middle" className="donut__cap">
          awarded
        </text>
      </svg>
      <figcaption className="legend">
        <span>
          <i className="sw sw--awarded" /> Awarded {pts(awarded)}
        </span>
        <span>
          <i className="sw sw--retained" /> Retained {pts(retained)}
        </span>
      </figcaption>
    </figure>
  );
}

export interface BarDatum {
  label: string;
  bid: number;
  awarded: number;
}

export function BarChart({ data, height = 220 }: { data: BarDatum[]; height?: number }) {
  const [hover, setHover] = useState<number | null>(null);
  if (data.length === 0 || data.every((d) => d.bid === 0 && d.awarded === 0)) return <div className="chart-empty">No activity in this period.</div>;
  const W = Math.max(320, data.length * 36);
  const H = height;
  const pad = { l: 56, r: 8, t: 10, b: 36 };
  const max = Math.max(1, ...data.map((d) => Math.max(d.bid, d.awarded)));
  const slot = (W - pad.l - pad.r) / data.length;
  const bw = Math.max(3, Math.min(14, slot / 2 - 3));
  const y = (v: number) => pad.t + (H - pad.t - pad.b) * (1 - v / max);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(max * f));
  const every = Math.ceil(data.length / 12);
  return (
    <div className="chart-scroll">
      <svg viewBox={`0 0 ${W} ${H}`} className="bars" role="img" aria-label="Bid and awarded points">
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} className="grid" />
            <text x={pad.l - 6} y={y(t) + 4} textAnchor="end" className="axis">
              {pts(t)}
            </text>
          </g>
        ))}
        {data.map((d, i) => {
          const x = pad.l + i * slot + slot / 2;
          return (
            <g key={d.label + i} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
              <rect x={x - bw - 1} y={y(d.bid)} width={bw} height={y(0) - y(d.bid)} className="bar bar--bid" />
              <rect x={x + 1} y={y(d.awarded)} width={bw} height={y(0) - y(d.awarded)} className="bar bar--awarded" />
              {i % every === 0 && (
                <text x={x} y={H - pad.b + 16} textAnchor="middle" className="axis">
                  {d.label}
                </text>
              )}
              <rect x={x - slot / 2} y={pad.t} width={slot} height={H - pad.t - pad.b} fill="transparent" />
            </g>
          );
        })}
      </svg>
      <div className="legend">
        <span>
          <i className="sw sw--bid" /> Bid points
        </span>
        <span>
          <i className="sw sw--awarded" /> Awarded points
        </span>
        {hover !== null && (
          <span className="legend__hover">
            {data[hover].label}: bid {pts(data[hover].bid)} · awarded {pts(data[hover].awarded)} · retained {pts(data[hover].bid - data[hover].awarded)}
          </span>
        )}
      </div>
    </div>
  );
}

/** Cumulative payout % trend with the 65–75 preferred and 60–80 acceptable reference bands. */
export function TrendChart({ points, height = 220 }: { points: { label: string; value: number | null }[]; height?: number }) {
  const vals = points.filter((p) => p.value !== null) as { label: string; value: number }[];
  if (vals.length === 0) return <div className="chart-empty">No cumulative history yet.</div>;
  const W = Math.max(320, points.length * 28);
  const H = height;
  const pad = { l: 44, r: 10, t: 10, b: 32 };
  const max = Math.max(100, ...vals.map((v) => v.value)) * 1.05;
  const x = (i: number) => pad.l + (points.length === 1 ? (W - pad.l - pad.r) / 2 : (i * (W - pad.l - pad.r)) / (points.length - 1));
  const y = (v: number) => pad.t + (H - pad.t - pad.b) * (1 - v / max);
  const path = points
    .map((p, i) => (p.value === null ? null : `${x(i)},${y(p.value)}`))
    .filter(Boolean)
    .join(" ");
  const every = Math.ceil(points.length / 10);
  return (
    <div className="chart-scroll">
      <svg viewBox={`0 0 ${W} ${H}`} className="trend" role="img" aria-label="Cumulative payout percentage">
        <rect x={pad.l} width={W - pad.l - pad.r} y={y(80)} height={y(60) - y(80)} className="band band--acceptable" />
        <rect x={pad.l} width={W - pad.l - pad.r} y={y(75)} height={y(65) - y(75)} className="band band--preferred" />
        {[0, 50, 100].filter((t) => t <= max).map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} className="grid" />
            <text x={pad.l - 6} y={y(t) + 4} textAnchor="end" className="axis">
              {t}%
            </text>
          </g>
        ))}
        <polyline points={path} className="trend__line" fill="none" />
        {points.map((p, i) =>
          p.value === null ? null : (
            <circle key={i} cx={x(i)} cy={y(p.value)} r="3" className="trend__dot">
              <title>{`${p.label}: ${pct(p.value)}`}</title>
            </circle>
          ),
        )}
        {points.map((p, i) =>
          i % every === 0 ? (
            <text key={`l${i}`} x={x(i)} y={H - 10} textAnchor="middle" className="axis">
              {p.label}
            </text>
          ) : null,
        )}
      </svg>
      <div className="legend">
        <span>
          <i className="sw sw--line" /> Cumulative payout %
        </span>
        <span>
          <i className="sw sw--preferred" /> Reference 65–75%
        </span>
        <span>
          <i className="sw sw--acceptable" /> 60–80%
        </span>
        <span className="muted">Reference ranges are long-run goals, not guarantees.</span>
      </div>
    </div>
  );
}
