import { useState } from "react";
import { Card } from "@/components/ui/Card";
import { fmt } from "@/lib/forecastMetrics";
import { outlineBtn } from "@/components/ui/PageShell";
import type { Co2AnnResult } from "@/models/co2ann.types";

const W = 720;
const H = 200;
const L = 52;
const R = 12;
const T = 12;
const B = 26;

/** Next-year ANN forecast: one line + ±1 SD band, with the headline numbers beside it. */
export function FutureForecastCard({
  future,
  unit,
  caption,
}: {
  future: NonNullable<Co2AnnResult["future"]>;
  unit?: string;
  caption?: string;
}) {
  const [copied, setCopied] = useState(false);
  const v = future.values;
  const n = v.length;
  if (n < 2) return null;

  // ±1 SD band: rolling window of ±15 points (or full series if shorter)
  const WIN = Math.min(15, Math.floor(n / 4) || 1);
  const mean = v.reduce((s, a) => s + a, 0) / n;
  const globalStd = Math.sqrt(v.reduce((s, a) => s + (a - mean) ** 2, 0) / n);
  const bandUpper = v.map((val, i) => {
    const slice = v.slice(Math.max(0, i - WIN), Math.min(n, i + WIN + 1));
    const sliceMean = slice.reduce((s, a) => s + a, 0) / slice.length;
    const sliceStd = Math.sqrt(slice.reduce((s, a) => s + (a - sliceMean) ** 2, 0) / slice.length) || globalStd * 0.3;
    return val + sliceStd;
  });
  const bandLower = v.map((val, i) => {
    const slice = v.slice(Math.max(0, i - WIN), Math.min(n, i + WIN + 1));
    const sliceMean = slice.reduce((s, a) => s + a, 0) / slice.length;
    const sliceStd = Math.sqrt(slice.reduce((s, a) => s + (a - sliceMean) ** 2, 0) / slice.length) || globalStd * 0.3;
    return val - sliceStd;
  });

  const lo = Math.min(...bandLower);
  const hi = Math.max(...bandUpper);
  const pad = (hi - lo) * 0.1 || 1;
  const x = (i: number) => L + (i / (n - 1)) * (W - L - R);
  const y = (val: number) => T + (1 - (val - (lo - pad)) / (hi - lo + 2 * pad)) * (H - T - B);

  const path = v.map((val, i) => `${i ? "L" : "M"} ${x(i).toFixed(1)} ${y(val).toFixed(1)}`).join(" ");
  const bandPath =
    bandUpper.map((val, i) => `${i ? "L" : "M"} ${x(i).toFixed(1)} ${y(val).toFixed(1)}`).join(" ") +
    " " +
    bandLower.map((val, i) => `L ${x(n - 1 - i).toFixed(1)} ${y(bandLower[n - 1 - i]).toFixed(1)}`).join(" ") +
    " Z";

  const ticks = [0, 1, 2].map((k) => lo - pad + ((hi - lo + 2 * pad) * k) / 2);
  const iMax = v.indexOf(Math.max(...v));
  const iMin = v.indexOf(Math.min(...v));
  const u = unit ? ` ${unit}` : "";
  const weekly = n > 1 && (Date.parse(future.dates[1]) - Date.parse(future.dates[0])) / 86400000 >= 6;
  const span = weekly ? `${n} weeks` : n >= 360 ? "12 months" : `${n} days`;

  const copyCaption = () => {
    if (!caption) return;
    navigator.clipboard.writeText(caption).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };

  return (
    <Card className="p-4 sm:p-5">
      <div className="flex items-center justify-between gap-3 flex-wrap mb-3">
        <h3 className="text-sm font-semibold text-[var(--color-text-primary)]">Next {span} (ANN forecast)</h3>
        <div className="flex items-center gap-2 flex-wrap">
          {caption && (
            <button onClick={copyCaption} className={`${outlineBtn} !py-1.5 !px-3 !text-xs no-print`}>
              {copied ? "Copied!" : "Copy caption"}
            </button>
          )}
          <span className="text-xs text-[var(--color-text-tertiary)]">
            {future.dates[0]} → {future.dates[n - 1]}
          </span>
        </div>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto" role="img" aria-label={`Forecast for the next ${span}, averaging ${fmt(mean)}${u}`}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={L} x2={W - R} y1={y(t)} y2={y(t)} stroke="var(--color-border)" />
            <text x={L - 8} y={y(t) + 3} textAnchor="end" fontSize="10" fill="var(--color-text-quaternary)" fontFamily="monospace">{fmt(t)}</text>
          </g>
        ))}
        {[0, Math.floor((n - 1) / 2), n - 1].map((i) => (
          <text key={i} x={x(i)} y={H - 8} textAnchor={i === 0 ? "start" : i === n - 1 ? "end" : "middle"} fontSize="10" fill="var(--color-text-quaternary)" fontFamily="monospace">{future.dates[i]}</text>
        ))}
        {/* ±1 SD confidence band */}
        <path d={bandPath} fill="var(--color-primary)" fillOpacity="0.12" stroke="none" />
        <path d={path} fill="none" stroke="var(--color-primary)" strokeWidth="2" strokeDasharray="6 3" strokeLinejoin="round" />
      </svg>
      <dl className="mt-3 grid grid-cols-3 gap-3 text-xs">
        {[
          ["Average", `${fmt(mean)}${u}`],
          ["Highest", `${fmt(Math.max(...v))}${u} · ${future.dates[iMax]}`],
          ["Lowest", `${fmt(Math.min(...v))}${u} · ${future.dates[iMin]}`],
        ].map(([k, val]) => (
          <div key={k}>
            <dt className="text-[var(--color-text-tertiary)]">{k}</dt>
            <dd className="font-mono text-[var(--color-text-primary)]">{val}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 text-xs text-[var(--color-text-tertiary)] leading-relaxed">
        {future.assumption === "monthly-climate"
          ? `This is an indicative outlook, not a ${weekly ? "week" : "day"}-by-${weekly ? "week" : "day"} prediction: it assumes each month's weather matches that month's average in your file, so expect real values to vary around it.`
          : "This is a seasonal outlook, not a day-by-day prediction: it assumes weather stays at the latest observed levels, so expect the real values to vary around it."}
        {" "}The shaded band shows ±1 standard deviation of the local forecast, indicating expected variability.
      </p>
    </Card>
  );
}
