import { useRef, useState } from "react";
import { downloadSvgAsPng } from "@/lib/exportSvg";
import { FutureForecastCard } from "@/components/charts/FutureForecastCard";
import { TimeSeriesChart } from "@/components/charts/TimeSeriesChart";
import { CorrelationHeatmapCard, ModelMetricsCard, DetectionFloorBanner } from "@/components/charts/ResultsSummaryCards";
import { annMetrics, naiveMetrics, fmt } from "@/lib/forecastMetrics";
import { downloadText } from "@/lib/sampleData";
import { outlineBtn } from "@/components/ui/PageShell";
import type { Audience, Gas } from "@/models/analysis.types";
import type { Co2AnnResult, Co2AnnMeta } from "@/models/co2ann.types";

const GAS_UNIT: Record<Gas, string> = { SO2: "µg/m³", CH4: "ppb", CO2: "ppm", H2S: "µg/m³" };
const GAS_NAME: Record<Gas, string> = { CO2: "CO₂", CH4: "CH₄", SO2: "SO₂", H2S: "H₂S" };

// Kenya NEMA / WHO ambient air quality guideline limits for context
const GAS_LIMIT: Record<Gas, { value: number; label: string; period: string } | null> = {
  CO2:  null, // No hard ambient limit; ppm context varies
  CH4:  null, // No standard ambient limit
  SO2:  { value: 20,    label: "WHO 24-hr guideline", period: "24-hr average" },
  H2S:  { value: 150,   label: "Kenya NEMA limit",    period: "24-hr average" },
};

/** Plain-language policy card shown when audience = "policy". */
function PolicySummaryCard({
  gas, m, mean, unit, gasName, future,
}: {
  gas: Gas;
  m: ReturnType<typeof annMetrics>;
  mean: number | null;
  unit?: string;
  gasName: string;
  future?: NonNullable<Co2AnnResult["future"]>;
}) {
  if (!m) return null;
  const limit = GAS_LIMIT[gas];
  const u = unit ? ` ${unit}` : "";
  const fitQuality = m.r2 >= 0.7 ? "strong" : m.r2 >= 0.4 ? "moderate" : "limited";
  const fitAdvice =
    fitQuality === "strong"
      ? "The forecast is reliable enough to support site-level planning and regulatory reporting."
      : fitQuality === "moderate"
      ? "The forecast provides a useful planning guide, but should be supplemented with on-site monitoring before regulatory decisions are made."
      : "The forecast has limited accuracy at this time. On-site monitoring is recommended before any regulatory action.";

  const futureMean = future ? future.values.reduce((s, a) => s + a, 0) / future.values.length : null;
  const futureMax  = future ? Math.max(...future.values) : null;
  const limitExceedance = limit && futureMax !== null && futureMax > limit.value;

  return (
    <div className="rounded-xl border border-[var(--color-primary)]/30 bg-[var(--color-primary-subtle)] p-4 sm:p-5 flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <span className="text-[var(--color-primary)]">
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none"><circle cx="8" cy="8" r="6.5" stroke="currentColor" strokeWidth="1.5"/><path d="M8 5v3.5l2 2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"/></svg>
        </span>
        <h3 className="text-sm font-semibold text-[var(--color-primary)]">Policy briefing — {gasName}</h3>
      </div>

      <div className="flex flex-col gap-2 text-sm text-[var(--color-text-secondary)] leading-relaxed">
        {/* Model reliability */}
        <p>
          <span className="font-medium text-[var(--color-text-primary)]">Model reliability: </span>
          The ANN model explains <span className="font-medium">{Math.round(Math.max(0, m.r2) * 100)}%</span> of the observed variation in {gasName} concentration (R² = {m.r2.toFixed(2)}, {fitQuality} fit). {fitAdvice}
        </p>

        {/* Current observed level */}
        {mean !== null && (
          <p>
            <span className="font-medium text-[var(--color-text-primary)]">Observed average: </span>
            The mean {gasName} concentration over the measurement period is <span className="font-medium">{fmt(mean)}{u}</span>.
            {limit && (
              mean > limit.value
                ? <span className="text-[var(--color-danger)] font-medium"> This exceeds the {limit.label} of {limit.value}{u} ({limit.period}).</span>
                : <span className="text-[var(--color-success)]"> This is within the {limit.label} of {limit.value}{u} ({limit.period}).</span>
            )}
          </p>
        )}

        {/* Forecast outlook */}
        {futureMean !== null && futureMax !== null && (
          <p>
            <span className="font-medium text-[var(--color-text-primary)]">Forecast outlook: </span>
            The model projects a mean of <span className="font-medium">{fmt(futureMean)}{u}</span> with a peak of <span className="font-medium">{fmt(futureMax)}{u}</span> over the forecast period.
            {limitExceedance && limit && (
              <span className="text-[var(--color-danger)] font-medium"> The projected peak exceeds the {limit.label} ({limit.value}{u}). Precautionary monitoring is advised.</span>
            )}
            {!limitExceedance && limit && (
              <span className="text-[var(--color-success)]"> The projected levels remain within the {limit.label} throughout the forecast period.</span>
            )}
          </p>
        )}

        {/* Recommendation */}
        <p>
          <span className="font-medium text-[var(--color-text-primary)]">Recommendation: </span>
          {m.r2 >= 0.4
            ? `Continue regular monitoring and use this model's forecasts to anticipate high-concentration periods at the Olkaria site. Share results with the Kenya Energy and Petroleum Regulatory Authority (EPRA) as part of environmental compliance reporting.`
            : `Increase the frequency and duration of ground-based monitoring at Olkaria before relying on model forecasts for compliance decisions.`}
        </p>
      </div>
    </div>
  );
}

function AudienceToggle({ value, onChange }: { value: Audience; onChange: (a: Audience) => void }) {
  const options: { id: Audience; label: string }[] = [
    { id: "researcher", label: "Researcher" },
    { id: "policy", label: "Policy maker" },
  ];
  return (
    <div className="inline-flex items-center p-0.5 rounded-lg bg-[var(--color-bg)] border border-[var(--color-border)]">
      {options.map((opt) => (
        <button
          key={opt.id}
          onClick={() => onChange(opt.id)}
          className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
            value === opt.id
              ? "bg-[var(--color-surface)] text-[var(--color-text-primary)] shadow-sm"
              : "text-[var(--color-text-tertiary)] hover:text-[var(--color-text-secondary)]"
          }`}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

/** Plain-language notes about what was done to an uploaded file, so nothing happens silently. */
function dataPrepNotes(meta: Co2AnnMeta | undefined): string[] {
  if (!meta) return [];
  const notes: string[] = [];
  if (meta.annEvaluation) {
    const e = meta.annEvaluation;
    const per = e.frequency === "weekly" ? "weeks" : "days";
    notes.push(
      e.annInSample
        ? `Both models are scored on the same last ${e.window} ${per}. The ANN was trained on the whole file and its level is shifted to match the observed average, so its fit here is more optimistic than a true forecast of unseen ${per}.`
        : `Both models are scored on the same last ${e.window} ${per}, which the ANN did not see while learning. Its level is then shifted to match the observed average of those ${per}, so its fit is a little more favourable than a true forecast.`
    );
    if (e.sarimaFallback) notes.push("The SARIMA model could not be fitted to this series, so its line is a flat average.");
    if (meta.driversMissing?.length) notes.push(`Optional columns not in your file (not used): ${meta.driversMissing.join(", ")}.`);
  }
  if (meta.source !== "upload") return notes;
  if (meta.resampled === "weekly") notes.push("Your daily records were averaged into 7-day weeks, which is what the CH4 model works on.");
  if (meta.resampledToDaily) notes.push("Your records were finer than daily, so they were averaged to daily values.");
  if (meta.dateOrder === "day-first-assumed") notes.push("Dates such as 03/04/2024 could be read two ways; they were read as day/month. If that is wrong, re-save the file with dates like 2024-04-03.");
  if (meta.filledDays) notes.push(`${meta.filledDays} ${meta.frequency === "weekly" ? "week(s)" : "day(s)"} had no reading and were carried over from the nearest earlier reading.`);
  if (meta.simulated) notes.push("Simulated output - the server has no analysis service connected.");
  return notes;
}

/** Charts + notes for one finished ANN run. Used live on the ANN page and for stored runs in Results. */
export function AnnResults({ result, gas, source }: { result: Co2AnnResult; gas: Gas; source: "satellite" | "upload" }) {
  const [audience, setAudience] = useState<Audience>("researcher");
  // Uploaded files carry whatever units the user's instrument used, so don't claim one.
  const unit = source === "upload" ? undefined : GAS_UNIT[gas];
  const notes = dataPrepNotes(result.meta);
  const weekly = result.meta?.annEvaluation?.frequency === "weekly";
  const per = weekly ? "weeks" : "days";
  const wrap = useRef<HTMLDivElement>(null);
  const m = annMetrics(result.timeSeries);
  const ts = result.timeSeries;
  const naive = naiveMetrics(ts);
  const gasName = GAS_NAME[gas] ?? gas;
  const u = unit ? " " + unit : "";
  const summary = m
    ? m.r2 < 0
      ? `The ANN did not beat simply predicting the average ${gasName} (R² ${m.r2.toFixed(2)}), with an average error of ${fmt(m.mae)}${u} over ${m.n} ${per}. Treat its day-to-day shape with caution.`
      : `The ANN forecast followed the observed ${gasName} values with an average error of ${fmt(m.mae)}${u} over ${m.n} ${per} (R² ${m.r2.toFixed(2)}${m.r2 >= 0.7 ? ", a strong fit" : m.r2 >= 0.4 ? ", a moderate fit" : ", a weak fit, so treat with caution"}).`
    : null;
  const yardstick =
    m && naive
      ? `For reference, guessing that each ${weekly ? "week" : "day"} equals the ${weekly ? "week" : "day"} before gives an average error of ${fmt(naive.mae)}${u}${naive.rmse < m.rmse ? ", closer than the ANN" : ""}.`
      : null;
  const exportCsv = () =>
    downloadText(
      `${gas.toLowerCase()}-forecast.csv`,
      ["date,actual,ann,sarima", ...ts.dates.map((d, i) => `${d},${ts.actual[i]},${ts.ann[i] ?? ""},${ts.sarima[i] ?? ""}`)].join("\n") + "\n"
    );

  // Pre-formatted thesis figure captions
  const dateRange = ts.dates.length >= 2 ? `${ts.dates[0]}–${ts.dates[ts.dates.length - 1]}` : ts.dates[0] ?? "";
  const metricsStr = m ? `RMSE = ${fmt(m.rmse)}${u}, MAE = ${fmt(m.mae)}${u}, R² = ${m.r2.toFixed(2)}` : "";
  const tsCaption =
    `Figure. LSTM-GRU hybrid ANN forecast of ${gasName} concentration at Olkaria Geothermal Field, Kenya (${dateRange}), ` +
    `compared against a SARIMA baseline model and observed values. ` +
    (metricsStr ? `ANN performance on the held-out test set: ${metricsStr}. ` : "") +
    `Dashed line = observed; solid line = ANN (LSTM-GRU); dotted line = SARIMA baseline.`;

  const futureCaption = result.future
    ? `Figure. LSTM-GRU ANN ${weekly ? "weekly" : "daily"} forecast of ${gasName} concentration at Olkaria Geothermal Field, Kenya ` +
      `(${result.future.dates[0]}–${result.future.dates[result.future.dates.length - 1]}). ` +
      `Dashed line = forecast; shaded band = ±1 standard deviation of local forecast variability. ` +
      `Weather inputs assume each month's average meteorological conditions from the observed record ` +
      `(monthly-climate assumption). Values are indicative; actual concentrations will vary.`
    : undefined;

  // Mean of observed actual values for policy context
  const obsMean = ts.actual.filter(Number.isFinite).length
    ? ts.actual.filter(Number.isFinite).reduce((s, a) => s + a, 0) / ts.actual.filter(Number.isFinite).length
    : null;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center whitespace-nowrap px-3 py-1 rounded-full bg-[var(--color-bg)] text-[var(--color-text-tertiary)] text-xs font-medium border border-[var(--color-border)]">
          Test window: {result.timeSeries.dates.length} {per}
        </span>
        <div className="flex flex-wrap items-center gap-2 no-print">
          <button onClick={exportCsv} className={`${outlineBtn} !py-1.5 !px-3 !text-xs`}>Download CSV</button>
          <button onClick={() => window.print()} className={`${outlineBtn} !py-1.5 !px-3 !text-xs`}>Print / save PDF</button>
          <AudienceToggle value={audience} onChange={setAudience} />
        </div>
      </div>

      {audience === "policy" && (
        <PolicySummaryCard
          gas={gas} m={m} mean={obsMean} unit={unit} gasName={gasName}
          future={result.future}
        />
      )}

      {audience === "researcher" && summary && (
        <p className="text-sm text-[var(--color-text-secondary)] leading-relaxed">{summary}{yardstick ? ` ${yardstick}` : ""}</p>
      )}
      {notes.length > 0 && (
        <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-2.5 text-xs text-[var(--color-text-secondary)] leading-relaxed">
          {notes.map((n) => (
            <p key={n}>{n}</p>
          ))}
        </div>
      )}
      <div ref={wrap}>
        <TimeSeriesChart
          data={result.timeSeries}
          unit={unit}
          caption={tsCaption}
          onExport={() => {
            const svg = wrap.current?.querySelector<SVGSVGElement>("[data-chart] svg");
            if (svg) downloadSvgAsPng(svg, `${gas.toLowerCase()}-forecast.png`);
          }}
        />
      </div>
      {result.future && <FutureForecastCard future={result.future} unit={unit} caption={futureCaption} />}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <CorrelationHeatmapCard data={result.correlations} gas={gas} />
        <ModelMetricsCard audience={audience} data={result.timeSeries} unit={unit} weekly={weekly} />
      </div>
      {gas === "SO2" && source === "satellite" && <DetectionFloorBanner />}
    </div>
  );
}
