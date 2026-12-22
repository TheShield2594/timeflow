import React, { useMemo, useState } from "react";
import type { TeamContext, TeamEntry } from "../services/teamService";
import { hasNoReportRows, useTeamEntries } from "../hooks/useTeam";
import { formatMinutes } from "../hooks";
import { useData } from "../contexts/DataContext";
import { useToday } from "../hooks/useToday";
import { addDaysStr, DATE_LOCALE, weekStartStr } from "../utils/dates";
import { RANGE_LABEL, rangeLabel, resolveRange } from "../utils/ranges";
import {
  bucketKeysFor, buildChartData, buildProjectBreakdown, getDaysInRange, pickBucket, sumMinutes, type Bucket,
} from "../utils/reportAggregations";
import { buildMemberTotals, countableEntries } from "../utils/teamAggregations";
import { DEFAULT_PROJECT_COLOR } from "../utils/colors";
import { buildExportFilename, exportToCSV, ROUNDING_LABELS, type RoundingRule } from "../services/csvExport";
import { SearchStatus } from "./SearchStatus";
import { SegmentedControl } from "./SegmentedControl";
import { Dropdown } from "./Dropdown";
import { FloatingActionBar } from "./FloatingActionBar";
import { Pill } from "./Pill";

const PAGE_SIZE = 9;
const PROJECT_PAGE_SIZE = 8;
const WEEKDAY_LABELS = ["Mon", "Tue", "Wed", "Thu", "Fri"];
const WEEKDAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"];

// The rounding choice is a device preference, not data — persisted separately
// from the personal Reports export so a manager can pick different rounding
// for what they send about their team.
const TEAM_ROUNDING_STORAGE_KEY = "tt_team_export_rounding";

function readStoredRounding(): RoundingRule {
  try {
    const v = localStorage.getItem(TEAM_ROUNDING_STORAGE_KEY);
    if (v && v in ROUNDING_LABELS) return v as RoundingRule;
  } catch { /* default below */ }
  return "exact";
}

type Scope = "direct" | "hierarchy";

/**
 * Week is its own period rather than Reports' This week / Last week pair: the
 * day grid pages back through any week with ‹ ›, which two fixed presets
 * would only cover half of. The longer periods are Reports' own, to date.
 */
type Period = "week" | "month" | "quarter" | "year" | "custom";
const PERIODS: Period[] = ["week", "month", "quarter", "year", "custom"];
const PERIOD_LABEL: Record<Period, string> = {
  week: "Week",
  month: RANGE_LABEL.month,
  quarter: RANGE_LABEL.quarter,
  year: RANGE_LABEL.year,
  custom: RANGE_LABEL.custom,
};

function bucketLabel(key: string, bucket: Bucket): string {
  const date = new Date((bucket === "month" ? `${key}-01` : key) + "T00:00:00");
  if (bucket === "month") return date.toLocaleDateString(DATE_LOCALE, { month: "short" });
  if (bucket === "week") return date.toLocaleDateString(DATE_LOCALE, { day: "numeric", month: "short" });
  return date.toLocaleDateString(DATE_LOCALE, { day: "numeric" });
}

interface MemberRow {
  id: string;
  name: string;
  isSelf: boolean;
  isDirect: boolean;
  dayMinutes: Map<string, number>;
  totalMinutes: number;
  missingDays: string[];
}

interface Props {
  teamContext: TeamContext;
}

/**
 * The manager view: one row per person, five bars each, sorted by hours.
 *
 * Sorted *descending* so the person with the least logged lands at the bottom
 * of the list, next to the pagination — the end of a list is where a reader
 * stops, and they are the row the page exists for.
 *
 * Bars here are the accent rather than a project colour: they encode hours per
 * person, and a person is not a project. Totals only — no descriptions, no
 * tickets. What a manager needs is whether the week is accounted for, not what
 * anybody wrote in a field.
 */
export const TeamPage: React.FC<Props> = ({ teamContext }) => {
  const { projects, tasks } = useData();
  const today = useToday();
  const [period, setPeriod] = useState<Period>("week");
  const [weekStart, setWeekStart] = useState(() => weekStartStr(today));
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");
  const [scope, setScope] = useState<Scope>("direct");
  const [search, setSearch] = useState("");
  const [visible, setVisible] = useState(PAGE_SIZE);
  const [visibleProjects, setVisibleProjects] = useState(PROJECT_PAGE_SIZE);
  // One person and/or one project to narrow the period report to, picked from
  // its own lists — the same move as Reports' "Where it went", so "how much
  // did Avery put into X this year" is the page itself rather than a CSV
  // opened somewhere else.
  const [personId, setPersonId] = useState<string | null>(null);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [rounding, setRounding] = useState<RoundingRule>(readStoredRounding);

  const isWeek = period === "week";
  const weekDays = useMemo(() => Array.from({ length: 7 }, (_, i) => addDaysStr(weekStart, i)), [weekStart]);
  const weekEnd = weekDays[6];
  const { from, to } = useMemo(
    () => (period === "week"
      ? { from: weekStart, to: weekEnd }
      : resolveRange({ preset: period, customFrom, customTo }, today)),
    [period, weekStart, weekEnd, customFrom, customTo, today],
  );

  const { entries, loading, error, truncated, refresh } = useTeamEntries(from, to, teamContext);

  const rows = useMemo<MemberRow[]>(() => {
    const directIds = new Set(teamContext.reports.map((m) => m.id));
    const byOwner = new Map<string, { name: string; entries: TeamEntry[] }>();
    // Reports first, so somebody with nothing logged still gets a row — that
    // silence is exactly what this page exists to show.
    teamContext.reports.forEach((m) => byOwner.set(m.id, { name: m.name, entries: [] }));
    entries.forEach((e) => {
      if (!e.ownerId) return;
      const bucket = byOwner.get(e.ownerId);
      if (bucket) bucket.entries.push(e);
      // Includes the manager themself and, at hierarchy depth > 1, indirect
      // reports — anyone whose rows the server said we may see.
      else byOwner.set(e.ownerId, { name: e.ownerName || "Unknown user", entries: [e] });
    });

    const out: MemberRow[] = [];
    byOwner.forEach(({ name, entries: memberEntries }, id) => {
      const dayMinutes = new Map<string, number>();
      memberEntries.forEach((e) => {
        // Open (running) entries carry no duration yet.
        if (!e.endTime) return;
        dayMinutes.set(e.date, (dayMinutes.get(e.date) || 0) + (e.durationMinutes || 0));
      });
      const isSelf = id === teamContext.myUserId;
      // Missing = a weekday of this week already past (or today) with nothing
      // logged. The manager's own row isn't flagged — this page is about the
      // team, and their own gaps show on their own screens.
      const missingDays = isSelf
        ? []
        : weekDays.filter((d, i) => i < 5 && d <= today && !(dayMinutes.get(d) ?? 0));
      out.push({
        id, name, isSelf,
        isDirect: directIds.has(id),
        dayMinutes,
        totalMinutes: [...dayMinutes.values()].reduce((sum, n) => sum + n, 0),
        missingDays,
      });
    });
    return out.sort((a, b) => b.totalMinutes - a.totalMinutes);
  }, [entries, teamContext, weekDays, today]);

  const inScope = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (r: { isDirect: boolean; name: string }) =>
      (scope === "direct" ? r.isDirect : true) && (!q || r.name.toLowerCase().includes(q));
  }, [scope, search]);

  const scoped = useMemo(() => rows.filter(inScope), [rows, inScope]);

  // --- The period report (everything but Week) ------------------------------
  //
  // Three nested sets, so each list can still offer what it would switch to:
  // the people list is narrowed by the project but not by the person, the
  // project list by the person but not by the project, and the headline, the
  // shape and the export by both. Narrowed by its own pick, a list would
  // collapse to the one row and leave nothing to switch to.
  const countable = useMemo(() => countableEntries(entries, from, to), [entries, from, to]);
  const allMembers = useMemo(
    () => buildMemberTotals(countable, teamContext, from, to, today),
    [countable, teamContext, from, to, today],
  );
  const scopeIds = useMemo(() => new Set(allMembers.filter(inScope).map((m) => m.id)), [allMembers, inScope]);
  // A pick that the toggle or the search has since hidden stops applying,
  // rather than narrowing the page to someone who isn't on it.
  const activePersonId = personId && scopeIds.has(personId) ? personId : null;
  const activeProjectId = projectId && projects.some((p) => p.id === projectId) ? projectId : null;

  const scopedEntries = useMemo(() => countable.filter((e) => scopeIds.has(e.ownerId)), [countable, scopeIds]);
  const projectEntries = useMemo(
    () => (activeProjectId ? scopedEntries.filter((e) => e.projectId === activeProjectId) : scopedEntries),
    [scopedEntries, activeProjectId],
  );
  const personEntries = useMemo(
    () => (activePersonId ? scopedEntries.filter((e) => e.ownerId === activePersonId) : scopedEntries),
    [scopedEntries, activePersonId],
  );
  const focused = useMemo(
    () => (activePersonId ? projectEntries.filter((e) => e.ownerId === activePersonId) : projectEntries),
    [projectEntries, activePersonId],
  );

  const members = useMemo(
    () => (activeProjectId
      ? buildMemberTotals(projectEntries, teamContext, from, to, today, false).filter(inScope)
      : allMembers.filter(inScope)),
    [activeProjectId, projectEntries, teamContext, from, to, today, allMembers, inScope],
  );
  const personMinutes = sumMinutes(personEntries);
  const projectRows = useMemo(
    () => buildProjectBreakdown(personEntries, projects, personMinutes),
    [personEntries, projects, personMinutes],
  );
  const focusedMinutes = sumMinutes(focused);
  const focusedPeople = new Set(focused.map((e) => e.ownerId)).size;
  const memberPeak = Math.max(...members.map((m) => m.totalMinutes), 1);

  const bucket: Bucket = pickBucket(getDaysInRange(from, to).length);
  const chart = useMemo(
    () => buildChartData(focused, bucketKeysFor(getDaysInRange(from, to), bucket), bucket),
    [focused, from, to, bucket],
  );
  const chartPeak = Math.max(...chart.map((p) => p.minutes), 1);

  const personName = activePersonId ? allMembers.find((m) => m.id === activePersonId)?.name : undefined;
  const projectName = activeProjectId ? projects.find((p) => p.id === activeProjectId)?.name : undefined;

  const directCount = isWeek ? rows.filter((r) => r.isDirect).length : allMembers.filter((m) => m.isDirect).length;
  const lineCount = isWeek ? rows.length : allMembers.length;

  const shown = scoped.slice(0, visible);
  const hidden = scoped.length - shown.length;
  const teamTotal = scoped.reduce((sum, r) => sum + r.totalMinutes, 0);
  const peak = Math.max(...scoped.flatMap((r) => [...r.dayMinutes.values()]), 1);
  const loggedPeople = scoped.filter((r) => r.totalMinutes > 0).length;
  const todayIndex = weekDays.indexOf(today);

  // Names but no rows: worth its own line, because the manager reading it is
  // the one person who can tell "nobody logged anything" from "I am not being
  // shown what they logged", and the admin who can fix the second needs to be
  // told which it was.
  const noReportRows = !loading && !error && hasNoReportRows(entries, teamContext, from, today);

  /**
   * Exactly the rows behind the people on screen.
   *
   * The button sits under a Direct/Whole-line toggle and a search box, and a
   * CSV that quietly carried the whole hierarchy is a manager sending out
   * other people's time they did not mean to send.
   *
   * `ownerName` (not `userDisplayName`) is the reliable per-row owner — see
   * teamService's FormattedValue-annotation fallback — so the CSV's "User"
   * column reflects who actually logged each row. The same goes for the id:
   * `ownerId` is the `ownerid` the server resolved, where `userId` is the
   * stamped `ever_userid` that older rows may not carry.
   */
  const exportEntries = useMemo(() => {
    // Outside Week, the export is the narrowed set the headline sums — the
    // same rule as Reports' project pick, extended to the person.
    if (!isWeek) return focused.map((e) => ({ ...e, userDisplayName: e.ownerName, userId: e.ownerId }));
    const visible = new Set(scoped.map((row) => row.id));
    return entries
      .filter((e) => e.ownerId && visible.has(e.ownerId) && e.date >= from && e.date <= to)
      .map((e) => ({ ...e, userDisplayName: e.ownerName, userId: e.ownerId! }));
  }, [isWeek, focused, entries, scoped, from, to]);

  const exportScope = [personName, projectName].filter(Boolean).join(" ");
  const handleExport = () =>
    exportToCSV(exportEntries, projects, tasks, buildExportFilename(from, to, exportScope, "timeflow-team"), rounding);

  const choosePeriod = (next: Period) => {
    // Custom opens on the dates already on screen, so it is an edit of the
    // period being read rather than a blank that reads as today.
    if (next === "custom" && !customFrom && !customTo) {
      setCustomFrom(from);
      setCustomTo(to);
    }
    // The week grid has no lists to pick from, so a pick carried into it
    // would narrow nothing while its chip still said it did.
    if (next === "week") {
      setPersonId(null);
      setProjectId(null);
    }
    setPeriod(next);
    setVisible(PAGE_SIZE);
    setVisibleProjects(PROJECT_PAGE_SIZE);
  };

  const setRoundingRule = (rule: RoundingRule) => {
    setRounding(rule);
    try { localStorage.setItem(TEAM_ROUNDING_STORAGE_KEY, rule); } catch { /* in-memory only */ }
  };

  return (
    <>
      <div className="page__head">
        <h1 className="page__title t-large-title">Team</h1>
        <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
          <span className="t-subhead t-secondary">{rangeLabel(from, to)}</span>
          {isWeek && (
            <div className="calendar__nav">
              <button className="cal-nav-btn" onClick={() => setWeekStart(addDaysStr(weekStart, -7))} aria-label="Previous week">‹</button>
              <button className="cal-nav-btn cal-nav-btn--today" onClick={() => setWeekStart(weekStartStr(today))}>This week</button>
              <button className="cal-nav-btn" onClick={() => setWeekStart(addDaysStr(weekStart, 7))} aria-label="Next week">›</button>
            </div>
          )}
        </div>
      </div>

      <div className="page__toolbar">
        <SegmentedControl
          ariaLabel="Team period"
          value={period}
          onChange={choosePeriod}
          options={PERIODS.map((p) => ({ value: p, label: PERIOD_LABEL[p] }))}
        />
        {period === "custom" && (
          <>
            <input
              className="input" type="date" aria-label="From"
              value={customFrom} onChange={(e) => setCustomFrom(e.target.value)}
            />
            <input
              className="input" type="date" aria-label="To"
              value={customTo} onChange={(e) => setCustomTo(e.target.value)}
            />
          </>
        )}
        {(personName || projectName) && (
          <div className="page__toolbar-right">
            <span className="t-subhead t-secondary">
              Only {[personName, projectName].filter(Boolean).join(" on ")}
            </span>
            {personName && <Pill tone="quiet" onClick={() => setPersonId(null)}>Show everyone</Pill>}
            {projectName && <Pill tone="quiet" onClick={() => setProjectId(null)}>Show all projects</Pill>}
          </div>
        )}
      </div>

      <div className="team__headline">
        <span className="t-display">{formatMinutes(isWeek ? teamTotal : focusedMinutes)}</span>
        <span className="t-body t-secondary">
          {isWeek ? (
            <>
              logged by {loggedPeople} {loggedPeople === 1 ? "person" : "people"}
              {weekStart === weekStartStr(today) ? " so far this week" : " that week"}
            </>
          ) : (
            <>
              logged by {personName ?? `${focusedPeople} ${focusedPeople === 1 ? "person" : "people"}`}
              {projectName ? ` on ${projectName}` : ""}
            </>
          )}
        </span>
      </div>

      <div className="page__toolbar">
        <SegmentedControl
          ariaLabel="Which reports to show"
          value={scope}
          onChange={(next) => { setScope(next); setVisible(PAGE_SIZE); }}
          options={[
            { value: "direct", label: `Direct ${directCount}` },
            { value: "hierarchy", label: `Whole line ${lineCount}` },
          ]}
        />
        <div className="page__toolbar-right">
          <input
            className="search"
            placeholder="Search people"
            aria-label="Search people"
            value={search}
            onChange={(e) => { setSearch(e.target.value); setVisible(PAGE_SIZE); }}
          />
          {/* Silent until the read lands. `rows` can't say so: it is seeded with
              the direct reports, who are there while loading and after a failure.
              Outside Week the list below is `members`, which a project narrows. */}
          <SearchStatus query={loading || error ? "" : search} count={isWeek ? scoped.length : members.length} noun={["person", "people"]} />
        </div>
      </div>

      {error ? (
        <div className="empty">
          <div className="empty__title t-title2">Couldn&rsquo;t read your team&rsquo;s time</div>
          <p className="empty__body t-body">{error}</p>
          <button type="button" className="empty__action" onClick={refresh}>Try again</button>
        </div>
      ) : loading ? (
        <div className="skeleton-stack" aria-hidden="true" style={{ marginTop: 24 }}>
          {[0, 1, 2, 3, 4].map((i) => <div key={i} className="skeleton" style={{ height: 40 }} />)}
        </div>
      ) : isWeek ? (
        <>
          <div className="team__grid-head" style={{ marginTop: 24 }}>
            <span />
            {WEEKDAY_LABELS.map((label, i) => (
              <span key={label} className={`team__col-label${i === todayIndex ? " team__col-label--today" : ""}`}>
                {label}
              </span>
            ))}
            <span className="team__col-label team__col-label--week">Week</span>
          </div>

          {shown.map((row) => (
            <div key={row.id} className="team__row">
              <span className="team__name">
                <span className="team__name-text">{row.name}{row.isSelf ? " (you)" : ""}</span>
                {row.missingDays.length > 0 && (
                  <span className="chip chip--warn">
                    {row.missingDays.length} missing
                  </span>
                )}
              </span>
              {/* The bars are a picture of the week; this is the week. A
                  `title=` is unreachable by keyboard and by most screen
                  readers, so the per-day numbers were mouse-only. */}
              <ul className="visually-hidden" aria-label={`${row.name}'s week`}>
                {weekDays.slice(0, 5).map((date, i) => (
                  <li key={date}>
                    {WEEKDAY_NAMES[i]}: {row.missingDays.includes(date) ? "missing" : formatMinutes(row.dayMinutes.get(date) ?? 0)}
                  </li>
                ))}
              </ul>
              {weekDays.slice(0, 5).map((date, i) => {
                const minutes = row.dayMinutes.get(date) ?? 0;
                const missing = row.missingDays.includes(date);
                const cls = missing
                  ? "team__bar team__bar--missing"
                  : minutes === 0
                    ? "team__bar team__bar--empty"
                    : `team__bar${date === today ? " team__bar--today" : ""}`;
                return (
                  <span key={date} className="team__bar-box" aria-hidden="true">
                    <span
                      className={cls}
                      style={{ height: missing ? "40%" : minutes === 0 ? "9%" : `${Math.max(10, (minutes / peak) * 100)}%` }}
                      title={`${WEEKDAY_LABELS[i]}: ${formatMinutes(minutes)}`}
                    />
                  </span>
                );
              })}
              <span className="team__week">{formatMinutes(row.totalMinutes)}</span>
            </div>
          ))}

          {hidden > 0 && (
            <button type="button" className="team__more" onClick={() => setVisible((n) => n + PAGE_SIZE)}>
              Show {hidden} more
            </button>
          )}

          {scoped.length === 0 && (
            <div className="empty">
              <div className="empty__title t-title2">Nobody matches that</div>
              <p className="empty__body t-body">Try a shorter search, or switch to the whole line.</p>
            </div>
          )}

          <TeamNote noReportRows={noReportRows} truncated={truncated} />
        </>
      ) : (
        <>
          {truncated && (
            // Every figure below is a sum, and a sum over a read that stopped
            // early is short by an amount nothing on screen gives away.
            <div className="empty" role="alert">
              <div className="empty__title t-title2">This period is too large to read in full</div>
              <p className="empty__body t-body">
                {truncated}. The totals below are short, and the export is off until the period is narrowed.
              </p>
            </div>
          )}

          {focusedMinutes > 0 ? (
            <>
              <div className="reports__bars-box">
                <div className="reports__bars" style={{ gridTemplateColumns: `repeat(${chart.length}, minmax(0, 1fr))` }}>
                  {chart.map((point) => (
                    <span
                      key={point.key}
                      className={`reports__bar${point.minutes === 0 ? " reports__bar--empty" : ""}`}
                      style={{ height: point.minutes === 0 ? "2%" : `${(point.minutes / chartPeak) * 100}%` }}
                    />
                  ))}
                </div>
              </div>
              {/* Every label at a daily bucket over a month is thirty numbers
                  in a row; the values are in the list for whoever needs them. */}
              <ul
                className="reports__bar-labels"
                style={{ gridTemplateColumns: `repeat(${chart.length}, minmax(0, 1fr))` }}
                aria-label="Time logged across the period"
              >
                {chart.map((point) => (
                  <li key={point.key} className="reports__bar-label">
                    <div className="reports__bar-day">{bucketLabel(point.key, bucket)}</div>
                    {chart.length <= 12 && (
                      <div className="reports__bar-value">{point.minutes > 0 ? formatMinutes(point.minutes) : "—"}</div>
                    )}
                    {chart.length > 12 && <span className="visually-hidden">{formatMinutes(point.minutes)}</span>}
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <div className="empty">
              <div className="empty__title t-title2">
                Nothing logged in this period{personName ? ` by ${personName}` : ""}{projectName ? ` on ${projectName}` : ""}
              </div>
              <p className="empty__body t-body">The people below are everyone this period covers.</p>
            </div>
          )}

          <div className="page__rule" style={{ marginTop: 32 }} />

          <h2 className="t-title2" style={{ marginTop: 32 }}>People</h2>
          <div className="team__member-head" aria-hidden="true">
            <span />
            <span />
            <span className="team__col-label">Weekdays</span>
            <span className="team__col-label team__col-label--week">Total</span>
          </div>
          {members.slice(0, visible).map((m) => (
            // A button, not a row with a click handler: narrowing the page to
            // one person is an action, and has to be reachable as one.
            <button
              type="button"
              key={m.id}
              className="team__member"
              aria-pressed={activePersonId === m.id}
              onClick={() => setPersonId((cur) => (cur === m.id ? null : m.id))}
            >
              <span className="team__name">
                <span className="team__name-text">{m.name}{m.isSelf ? " (you)" : ""}</span>
              </span>
              <span className="team__member-track" aria-hidden="true">
                <span className="team__member-fill" style={{ width: `${(m.totalMinutes / memberPeak) * 100}%` }} />
              </span>
              {/* Weekdays with time over weekdays elapsed, as a count rather
                  than a "missing" flag: over a quarter, leave and holidays
                  are most of the gap, and this page can't tell them apart. */}
              <span className="team__member-days">
                {`${m.elapsedWeekdays - m.missingWeekdays} of ${m.elapsedWeekdays}`}
              </span>
              <span className="team__week">{formatMinutes(m.totalMinutes)}</span>
            </button>
          ))}
          {members.length > visible && (
            <button type="button" className="team__more" onClick={() => setVisible((n) => n + PAGE_SIZE)}>
              Show {members.length - visible} more
            </button>
          )}
          {members.length === 0 && (
            <div className="empty">
              <div className="empty__title t-title2">Nobody matches that</div>
              <p className="empty__body t-body">
                {projectName ? `Nobody here logged time on ${projectName} in this period.` : "Try a shorter search, or switch to the whole line."}
              </p>
            </div>
          )}

          {projectRows.length > 0 && (
            <>
              <h2 className="t-title2" style={{ marginTop: 40 }}>Where it went</h2>
              <div className="prop-list">
                {projectRows.slice(0, visibleProjects).map((row) => (
                  <button
                    type="button"
                    key={row.project.id}
                    className="prop-row prop-row--pick"
                    aria-pressed={activeProjectId === row.project.id}
                    onClick={() => setProjectId((cur) => (cur === row.project.id ? null : row.project.id))}
                  >
                    <span className="prop-row__name">{row.project.name}</span>
                    <span className="prop-row__value">{formatMinutes(row.minutes)} · {row.percent}%</span>
                    <span className="prop-row__track">
                      <span
                        className="prop-row__fill"
                        style={{
                          width: `${(row.minutes / Math.max(1, personMinutes)) * 100}%`,
                          "--pc": row.project.color || DEFAULT_PROJECT_COLOR,
                        } as React.CSSProperties}
                      />
                    </span>
                  </button>
                ))}
              </div>
              {projectRows.length > visibleProjects && (
                <button type="button" className="team__more" onClick={() => setVisibleProjects((n) => n + PROJECT_PAGE_SIZE)}>
                  Show {projectRows.length - visibleProjects} more
                </button>
              )}
            </>
          )}

          <TeamNote noReportRows={noReportRows} truncated={null} />
        </>
      )}

      <FloatingActionBar
        hint={
          <span className="team__rounding">
            Rounding ·{" "}
            <Dropdown
              value={rounding}
              onChange={setRoundingRule}
              ariaLabel="Rounding applied to exported durations"
              direction="up"
              options={(Object.keys(ROUNDING_LABELS) as RoundingRule[]).map((rule) => ({
                value: rule,
                label: ROUNDING_LABELS[rule].toLowerCase(),
              }))}
            />
          </span>
        }
      >
        {/* A partial file looks exactly like a complete one once it's
            somewhere else, so nothing is written from a read that stopped
            early. */}
        <Pill
          tone="primary"
          onClick={handleExport}
          // Loading counts too: the hook holds the last period's rows until
          // the new read lands, and those must not leave under this period's
          // file name.
          disabled={loading || Boolean(error) || Boolean(truncated) || exportEntries.length === 0}
        >
          Export CSV
        </Pill>
      </FloatingActionBar>
    </>
  );
};

/** What the page can and can't see, under either view. */
function TeamNote({ noReportRows, truncated }: { noReportRows: boolean; truncated: string | null }) {
  return (
    <p className="team__note">
      Hierarchy security decides who appears here — the page never widens the read.
      Totals only; no descriptions, no tickets.
      {noReportRows && " Your reports' names resolved but none of their rows came back, which is either a quiet period or a read this app isn't permitted."}
      {truncated && ` ${truncated}`}
    </p>
  );
}
