import React, { useMemo, useState } from "react";
import { DATE_LOCALE } from "../utils/dates";
import { formatMinutes } from "../hooks";
import { useData } from "../contexts/DataContext";
import { useRangeRequest } from "../contexts/DataRangeContext";
import { useToday } from "../hooks/useToday";
import { useRangeStatus } from "../hooks/useRangeStatus";
import {
  bucketKeysFor, buildChartData, buildProjectBreakdown, buildTaskBreakdown,
  countActiveDays, filterEntriesForRange, findNarrowestRangeWithData,
  getDaysInRange, pickBucket, sumMinutes, type Bucket,
} from "../utils/reportAggregations";
import { previousPeriod, RANGE_LABEL, rangeLabel, resolveRange, type RangePreset, type RangeState } from "../utils/ranges";
import { DEFAULT_PROJECT_COLOR } from "../utils/colors";
import { buildExportFilename, exportToCSV } from "../services/csvExport";
import { useExportRounding } from "../hooks/useExportRounding";
import { ListCard, ListRow } from "./ListCard";
import { RoundingSelect } from "./RoundingSelect";
import { SegmentedControl } from "./SegmentedControl";
import { FloatingActionBar } from "./FloatingActionBar";
import { Pill } from "./Pill";

const PRESETS: RangePreset[] = ["thisWeek", "lastWeek", "month", "quarter", "year"];
// What the control offers. Custom is not among PRESETS because that list also
// feeds the empty-range recovery, which can only offer a period it can resolve
// without asking the reader for dates.
const CONTROL_PRESETS: RangePreset[] = [...PRESETS, "custom"];

/** Sentence-initial, because it opens the sparse-data line. */
const PERIOD_NOUN: Record<RangePreset, string> = {
  thisWeek: "A week",
  lastWeek: "A week",
  month: "A month",
  quarter: "A quarter",
  year: "A year",
  custom: "A range",
};

function shortLabel(key: string, bucket: Bucket): string {
  const date = new Date((bucket === "month" ? `${key}-01` : key) + "T00:00:00");
  if (bucket === "month") return date.toLocaleDateString(DATE_LOCALE, { month: "short" });
  if (bucket === "week") return date.toLocaleDateString(DATE_LOCALE, { day: "numeric", month: "short" });
  return date.toLocaleDateString(DATE_LOCALE, { weekday: "short" });
}

/**
 * One headline, one shape, two rankings.
 *
 * It opens on **last** week rather than this one. A report on an unfinished
 * week is a chart of a half-day: every Monday it would say the team collapsed,
 * and by Friday it would say they recovered. The week you can actually draw a
 * conclusion from is the one that has ended.
 */
export const ReportsPage: React.FC = () => {
  const { entries, projects, tasks, refreshEntries } = useData();
  const today = useToday();
  const [range, setRange] = useState<RangeState>({ preset: "lastWeek", customFrom: "", customTo: "" });
  // One project to scope the page to, picked from "Where it went". Everything
  // but that list follows it — headline, delta, shape, tasks and the export —
  // so the answer to "how much on X in October" is the page itself.
  const [projectId, setProjectId] = useState<string | null>(null);
  const [rounding, setRounding] = useExportRounding();

  const { from, to } = useMemo(() => resolveRange(range, today), [range, today]);
  const prior = useMemo(() => previousPeriod(from, to), [from, to]);
  // Both spans are held open: the delta is a claim about the earlier one, so
  // it has to be loaded, not guessed from whatever happens to be in memory.
  useRangeRequest("reports", prior.from, to);
  // ...and asked for is not loaded. Every figure below is a sum, and a sum
  // over a half-fetched window is short by an amount nothing on screen gives
  // away — Quarter's prior period reaches ~180 days back, well past the
  // 90-day baseline, so the delta used to be wrong for the whole of that
  // fetch, and for good if it failed (#187). The two spans are checked apart
  // so the period on screen doesn't wait on the one it's compared with.
  const status = useRangeStatus(from, to);
  const priorStatus = useRangeStatus(prior.from, prior.to);

  const inRange = useMemo(() => filterEntriesForRange(entries, from, to), [entries, from, to]);
  const filtered = useMemo(
    () => (projectId ? inRange.filter((e) => e.projectId === projectId) : inRange),
    [inRange, projectId],
  );
  const priorFiltered = useMemo(() => {
    const before = filterEntriesForRange(entries, prior.from, prior.to);
    // The delta is a claim about the same scope, or it compares a project to
    // everything.
    return projectId ? before.filter((e) => e.projectId === projectId) : before;
  }, [entries, prior, projectId]);
  const scopeName = projectId ? projects.find((p) => p.id === projectId)?.name : undefined;

  const totalMinutes = sumMinutes(filtered);
  const priorMinutes = sumMinutes(priorFiltered);
  const delta = totalMinutes - priorMinutes;

  const days = useMemo(() => getDaysInRange(from, to), [from, to]);
  const bucket: Bucket = pickBucket(days.length);
  const bucketKeys = useMemo(() => bucketKeysFor(days, bucket), [days, bucket]);
  const chart = useMemo(() => buildChartData(filtered, bucketKeys, bucket), [filtered, bucketKeys, bucket]);

  const maxBar = Math.max(...chart.map((p) => p.minutes), 1);
  // Averaged over the buckets that have anything in them, not over the whole
  // range: a week with two days off averages over five days, because that is
  // the number a person means when they ask what their days look like.
  const workedBuckets = chart.filter((p) => p.minutes > 0);
  const average = workedBuckets.length > 0 ? totalMinutes / workedBuckets.length : 0;

  // Built from the whole range, not the scoped entries: scoped, the list would
  // collapse to the one project and there'd be nothing left to switch to. Its
  // percentages stay shares of everything in the range.
  const rangeMinutes = sumMinutes(inRange);
  const projectRows = useMemo(
    () => buildProjectBreakdown(inRange, projects, rangeMinutes).slice(0, 6),
    [inRange, projects, rangeMinutes]
  );
  const taskRows = useMemo(
    () => buildTaskBreakdown(filtered, tasks, projects, 6),
    [filtered, tasks, projects]
  );

  const isEmpty = filtered.length === 0;
  const trackedDays = countActiveDays(filtered);

  /**
   * The narrowest other period that does hold something.
   *
   * An empty report is a dead end unless it can say where the time went
   * instead — and "widen the range" is advice the page is in a position to
   * take on the reader's behalf.
   */
  const recovery = useMemo(() => {
    if (!isEmpty) return null;
    const candidates = PRESETS
      .filter((preset) => preset !== range.preset)
      .map((preset) => ({ preset, label: RANGE_LABEL[preset], ...resolveRange({ preset, customFrom: "", customTo: "" }, today) }));
    return findNarrowestRangeWithData(projectId ? entries.filter((e) => e.projectId === projectId) : entries, candidates);
  }, [isEmpty, entries, range.preset, today, projectId]);

  return (
    <>
      <div className="page__head">
        <h1 className="page__title t-large-title">Reports</h1>
      </div>

      <div className="page__toolbar">
        <SegmentedControl
          ariaLabel="Report period"
          value={range.preset}
          onChange={(preset) => setRange((r) => (
            // Opening Custom on the dates already on screen, so it is an edit
            // of the period being read rather than a blank that reads as today.
            preset === "custom" && !r.customFrom && !r.customTo
              ? { preset, customFrom: from, customTo: to }
              : { ...r, preset }
          ))}
          options={CONTROL_PRESETS.map((preset) => ({ value: preset, label: RANGE_LABEL[preset] }))}
        />
        {range.preset === "custom" && (
          <>
            <input
              className="input" type="date" aria-label="From"
              value={range.customFrom} onChange={(e) => setRange((r) => ({ ...r, customFrom: e.target.value }))}
            />
            <input
              className="input" type="date" aria-label="To"
              value={range.customTo} onChange={(e) => setRange((r) => ({ ...r, customTo: e.target.value }))}
            />
          </>
        )}
        {scopeName && (
          <div className="page__toolbar-right">
            <span className="t-subhead t-secondary">Only {scopeName}</span>
            <Pill tone="quiet" onClick={() => setProjectId(null)}>Show all projects</Pill>
          </div>
        )}
      </div>

      <div className="t-group-label t-secondary" style={{ marginTop: 28 }}>{rangeLabel(from, to)}</div>

      {status === "loading" ? (
        <div className="empty" role="status">
          <p className="empty__title t-body">Loading this period…</p>
        </div>
      ) : status === "failed" ? (
        <div className="empty" role="alert">
          <div className="empty__title t-title2">This period didn&rsquo;t finish loading</div>
          <p className="empty__body t-body">
            Totals from part of a period would be short with nothing to show it, so none are shown.
          </p>
          <button type="button" className="empty__action" onClick={() => { void refreshEntries(); }}>
            Try again
          </button>
        </div>
      ) : isEmpty || trackedDays < 3 ? (
        <div className="empty">
          <div className="empty__title t-title2">
            {isEmpty
              ? `Nothing tracked in this period${scopeName ? ` on ${scopeName}` : ""}`
              : `${3 - trackedDays === 1 ? "One more day" : "Two more days"} and this becomes useful`}
          </div>
          <p className="empty__body t-body">
            {isEmpty
              ? "A report can only show what was tracked. Pick a wider period, or log the time you have already spent."
              /* Names the period that is actually selected. "A week needs
                 three tracked days" under a Quarter filter describes
                 something the reader did not ask for. */
              : `${PERIOD_NOUN[range.preset]} needs three tracked days before its shape means anything. You have ${trackedDays === 1 ? "one" : trackedDays}.`}
          </p>
          {recovery && (
            <button
              type="button"
              className="empty__action"
              onClick={() => setRange((r) => ({ ...r, preset: recovery.preset as RangePreset }))}
            >
              You logged {formatMinutes(recovery.minutes)} in {recovery.label.toLowerCase()}
            </button>
          )}
          {!isEmpty && (
            <div className="reports__headline">
              <span className="reports__total t-display">{formatMinutes(totalMinutes)}</span>
            </div>
          )}
        </div>
      ) : (
        <>
          <div className="reports__headline">
            <span className="reports__total t-display">{formatMinutes(totalMinutes)}</span>
            <span className="reports__delta">
              {priorStatus === "loading"
                ? "loading the period before…"
                : priorStatus === "failed"
                  ? "the period before didn’t load"
                  : delta === 0
                    ? "level with the period before"
                    : `${delta > 0 ? "+" : "−"}${formatMinutes(Math.abs(delta))} on the period before`}
            </span>
          </div>

          {/* The average line lives inside the *same* box the bar percentages
              scale against. Put it in a wrapper that also holds the label row
              and every `bottom:` resolves against a taller box than the bars
              do — which is how an average line ends up drawn through the
              wrong bar. */}
          <div className="reports__bars-box">
            <div
              className="reports__bars"
              style={{ gridTemplateColumns: `repeat(${chart.length}, minmax(0, 1fr))` }}
            >
              {chart.map((point) => (
                <span
                  key={point.key}
                  className={`reports__bar${point.minutes === 0 ? " reports__bar--empty" : ""}`}
                  style={{ height: point.minutes === 0 ? "2%" : `${(point.minutes / maxBar) * 100}%` }}
                />
              ))}
            </div>
            {average > 0 && (
              <>
                <div className="reports__avg-line" style={{ bottom: `${(average / maxBar) * 100}%` }} />
                <div className="reports__avg-label" style={{ bottom: `calc(${(average / maxBar) * 100}% + 4px)` }}>
                  avg {formatMinutes(Math.round(average))}
                </div>
              </>
            )}
          </div>
          <div
            className={`reports__bar-labels${chart.length > 7 ? " reports__bar-labels--many" : ""}`}
            style={{ gridTemplateColumns: `repeat(${chart.length}, minmax(0, 1fr))` }}
          >
            {chart.map((point) => (
              <div key={point.key} className="reports__bar-label">
                <div className="reports__bar-day">{shortLabel(point.key, bucket)}</div>
                <div className="reports__bar-value">{point.minutes > 0 ? formatMinutes(point.minutes) : "—"}</div>
              </div>
            ))}
          </div>

          <div className="page__rule" style={{ marginTop: 32 }} />

          <div className="reports__split">
            <div>
              <h2 className="t-title2">Where it went</h2>
              <div className="prop-list">
                {projectRows.map((row) => (
                  // A button, not a row with a click handler: picking a project
                  // is an action, and has to be reachable and announced as one.
                  <button
                    type="button"
                    key={row.project.id}
                    className="prop-row prop-row--pick"
                    aria-pressed={projectId === row.project.id}
                    onClick={() => setProjectId((cur) => (cur === row.project.id ? null : row.project.id))}
                  >
                    <span className="prop-row__name">{row.project.name}</span>
                    {/* The percentages come allocated, not rounded row by row:
                        they are read as one stack and added up by eye, so
                        three equal projects have to read 34/33/33 (#113). */}
                    <span className="prop-row__value">{formatMinutes(row.minutes)} · {row.percent}%</span>
                    <span className="prop-row__track">
                      <span
                        className="prop-row__fill"
                        style={{
                          width: `${(row.minutes / Math.max(1, rangeMinutes)) * 100}%`,
                          "--pc": row.project.color || DEFAULT_PROJECT_COLOR,
                        } as React.CSSProperties}
                      />
                    </span>
                  </button>
                ))}
              </div>
            </div>

            <div>
              <h2 className="t-title2" style={{ marginBottom: 12 }}>Top tasks</h2>
              <ListCard>
                {taskRows.map((row) => (
                  <ListRow
                    key={row.task.id}
                    color={row.project?.color}
                    title={row.task.name}
                    subtitle={row.project?.name}
                    value={formatMinutes(row.minutes)}
                  />
                ))}
              </ListCard>
            </div>
          </div>
        </>
      )}

      <FloatingActionBar
        hint={<RoundingSelect value={rounding} onChange={setRounding} />}
      >
        <Pill
          tone="primary"
          onClick={() => exportToCSV(filtered, projects, tasks, buildExportFilename(from, to, scopeName), rounding)}
          // A partial file looks exactly like a complete one once it's
          // somewhere else, so nothing is written until the period is held.
          disabled={isEmpty || status !== "ready"}
        >
          Export CSV
        </Pill>
      </FloatingActionBar>
    </>
  );
};
