import React, { useEffect, useMemo, useRef, useState } from "react";
import type { TimeEntry } from "../types";
import { formatMinutes } from "../hooks";
import { useData } from "../contexts/DataContext";
import { overlappingMinutes } from "../utils/overlaps";
import { copyEntriesToDate, previousWorkedDay } from "../utils/copyDay";
import { OverlapMark } from "./OverlapMark";
import { useRangeRequest } from "../contexts/DataRangeContext";
import { useToday } from "../hooks/useToday";
import { useEntriesOnDate } from "../hooks/useEntriesOnDate";
import type { WorkingHours } from "../hooks/useWorkingHours";
import { DATE_LOCALE, MINUTES_PER_DAY, addDaysStr, clockAt, friendlyDate, minutesBetween, minutesOfDay } from "../utils/dates";
import { byId, indexById } from "../utils/entityIndex";
import { findUntrackedGaps, missedWorkdayGap, type Gap } from "../utils/gaps";
import { RANGE_LABEL, rangeLabel, resolveRange, type RangePreset, type RangeState } from "../utils/ranges";
import { buildExportFilename, exportToCSV } from "../services/csvExport";
import { useExportRounding } from "../hooks/useExportRounding";
import { EntrySheet, draftForEntry, draftForSpan, type EntryDraft } from "./EntrySheet";
import { ListCard, ListRow } from "./ListCard";
import { RoundingSelect } from "./RoundingSelect";
import { SegmentedControl } from "./SegmentedControl";
import { FloatingActionBar } from "./FloatingActionBar";
import { Pill } from "./Pill";
import { JiraLink } from "./JiraLink";
import { jiraTicketUrl } from "../utils/jira";

const PRESETS: RangePreset[] = ["thisWeek", "lastWeek", "month", "custom"];
const INITIAL_VISIBLE_DAYS = 30;

/** What the header total is a total *of* — "6h this week", never "6h in custom". */
function totalPhrase(preset: RangePreset, from: string, to: string): string {
  if (preset === "thisWeek") return "this week";
  if (preset === "lastWeek") return "last week";
  if (preset === "month") return "this month";
  return from === to ? `on ${rangeLabel(from, to)}` : rangeLabel(from, to);
}

/**
 * The clock, re-read every thirty seconds.
 *
 * The running row's duration and the trailing untracked gap are both measured
 * against "now", and reading the clock once at render froze them until some
 * unrelated state change happened to re-render the page. A minute is the
 * finest either figure is shown at, so it is also the fastest this needs to
 * tick — and it is deliberately not a second, which would re-render the whole
 * list sixty times a minute for a digit that doesn't change (#95).
 */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const handle = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(handle);
  }, []);
  return now;
}

interface Props {
  workingHours: WorkingHours;
  /** Navigate to Projects — the first-run move when nothing exists yet. */
  onGoToProjects?: () => void;
  /** Restart the timer from an entry — the shell owns the timer. */
  onContinue: (entry: TimeEntry) => void;
  timerBusy: boolean;
}

interface SheetState {
  mode: "create" | "edit";
  draft: EntryDraft;
  id?: string;
  /** Distinct per open — see `openSheet`. */
  nonce: number;
}

/** One line of a day group: something that was tracked, or something that
 *  wasn't. Both are things the day is telling you. */
type Row =
  | { kind: "entry"; at: number; entry: TimeEntry }
  | { kind: "gap"; at: number; gap: Gap };

/**
 * The list, grouped by day.
 *
 * The one structural change from the old timesheet: an untracked gap is a
 * *row inside the day it belongs to*, not a badge somewhere else. A day with
 * a hole in it should read as a day with a hole in it, in the same column and
 * at the same weight as the work either side.
 */
const weekdayOf = (date: string) =>
  new Date(`${date}T00:00:00`).toLocaleDateString(DATE_LOCALE, { weekday: "short" });

export const TimesheetPage: React.FC<Props> = ({ workingHours, onGoToProjects, onContinue, timerBusy }) => {
  const { entries, projects, tasks, rangeLoading, deleteEntry, editEntry, createEntry, createEntries, loadTasksForProject, addTask } = useData();
  const entriesOnDate = useEntriesOnDate();
  const today = useToday();
  const [sheet, setSheet] = useState<SheetState | null>(null);
  // EntrySheet seeds its form from `initial` once, so a sheet that replaces
  // another has to remount to show its own draft. "Fill it" inside the sheet
  // does exactly that swap, and unkeyed, the form kept the previous entry's
  // values while the mode became create — Save then filed a copy of it. A
  // counter rather than a key built from the draft: two drafts can share a
  // date and start time and still be different sheets.
  const sheetNonce = useRef(0);
  const openSheet = (next: Omit<SheetState, "nonce">) => setSheet({ ...next, nonce: ++sheetNonce.current });
  const [search, setSearch] = useState("");
  const [visibleDays, setVisibleDays] = useState(INITIAL_VISIBLE_DAYS);
  const [range, setRange] = useState<RangeState>({ preset: "thisWeek", customFrom: "", customTo: "" });

  const { from, to } = useMemo(() => resolveRange(range, today), [range, today]);
  useRangeRequest("timesheet", from, to);

  const projectById = useMemo(() => indexById(projects), [projects]);
  const taskById = useMemo(() => indexById(tasks), [tasks]);
  const nowMs = useNow();
  // Clock position, for placing gaps on today's line — a position, not a
  // duration, so minutes-of-day is the right unit here.
  const nowMinutes = useMemo(() => minutesOfDay(new Date(nowMs).toISOString()), [nowMs]);

  useEffect(() => { setVisibleDays(INITIAL_VISIBLE_DAYS); }, [from, to, search]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return entries.filter((e) => {
      if (e.date < from || e.date > to) return false;
      if (!q) return true;
      const project = projectById.get(e.projectId);
      const task = byId(taskById, e.taskId);
      return [e.description, project?.name, task?.name, e.jiraTicket].some((s) => s?.toLowerCase().includes(q));
    });
  }, [entries, from, to, search, projectById, taskById]);

  const totalMinutes = filtered.reduce((sum, e) => sum + (e.durationMinutes || 0), 0);

  // Every entry in the loaded range, grouped once. The gap search below needs
  // the whole day rather than the filtered rows, and re-scanning `entries`
  // inside the per-day map made that O(days × entries) — over a quarter, on
  // every keystroke in the search box.
  const allByDate = useMemo(() => {
    const map = new Map<string, TimeEntry[]>();
    for (const entry of entries) {
      if (!map.has(entry.date)) map.set(entry.date, []);
      map.get(entry.date)!.push(entry);
    }
    return map;
  }, [entries]);

  // "Same as Mon" on a missed day. It asserts only what the user chose to: the
  // copy carries no descriptions, and one Undo takes back every row it wrote.
  const copyDay = (sourceDate: string, targetDate: string) => {
    const copies = copyEntriesToDate(allByDate.get(sourceDate) ?? [], targetDate);
    if (copies.length === 0) return;
    void createEntries(copies, (n) =>
      `Copied ${n} ${n === 1 ? "entry" : "entries"} from ${weekdayOf(sourceDate)} to ${weekdayOf(targetDate)}.`);
  };

  const days = useMemo(() => {
    const byDate = new Map<string, TimeEntry[]>();
    for (const entry of filtered) {
      if (!byDate.has(entry.date)) byDate.set(entry.date, []);
      byDate.get(entry.date)!.push(entry);
    }
    // A weekday with nothing logged gets a group too, so the day you forgot is
    // on the page you reconcile the week on. Not while a search is narrowing
    // the list (an unmatched day isn't an empty one), not while the range is
    // still loading (every day would look empty for a moment), and not on a
    // range with nothing in it at all: the empty state already says that, and
    // names the last entry, which a column of blank days wouldn't.
    const missed = new Map<string, Gap>();
    if (search.trim() === "" && !rangeLoading && byDate.size > 0) {
      for (let date = to < today ? to : today; date >= from; date = addDaysStr(date, -1)) {
        if (allByDate.has(date)) continue;
        const gap = missedWorkdayGap({
          date,
          today,
          nowMinutes,
          workDayStartMin: workingHours.startMin,
          workDayEndMin: workingHours.endMin,
          gapMustExceedMinutes: workingHours.gapMustExceedMinutes,
        });
        if (gap) missed.set(date, gap);
      }
    }
    const missedDays = [...missed.entries()].map(([date, gap]) => ({
      date,
      rows: [{ kind: "gap" as const, at: gap.startMin, gap }] as Row[],
      total: 0,
      overlap: 0,
    }));
    return [...byDate.entries()]
      .sort((a, b) => b[0].localeCompare(a[0]))
      .map(([date, dayEntries]) => {
        // A search narrows what is *shown*, but a gap is a fact about the
        // whole day — computing it from the filtered rows would invent holes
        // wherever the search hid an entry, so a search suppresses them
        // entirely rather than reporting the wrong ones.
        const gaps: Gap[] = search.trim() === "" && date <= today
          ? findUntrackedGaps({
              entries: allByDate.get(date) ?? [],
              date,
              nowMinutes: date === today ? nowMinutes : MINUTES_PER_DAY,
              upperBoundMin: date === today ? nowMinutes : undefined,
              workDayStartMin: workingHours.startMin,
              workDayEndMin: workingHours.endMin,
              gapMustExceedMinutes: workingHours.gapMustExceedMinutes,
            })
          : [];
        // Entries and gaps in one list, newest first. A gap collected into a
        // block at the foot of the day would read as a footnote about the day;
        // sitting between the two entries it separates, it reads as what it
        // is — the part of the afternoon nobody accounted for.
        const rows: Row[] = [
          ...dayEntries.map((entry) => ({
            kind: "entry" as const, at: minutesOfDay(entry.startTime), entry,
          })),
          ...gaps.map((gap) => ({ kind: "gap" as const, at: gap.startMin, gap })),
        ].sort((a, b) => b.at - a.at);

        return {
          date,
          rows,
          total: dayEntries.reduce((sum, e) => sum + (e.durationMinutes || 0), 0),
          // Over the same rows the total sums, so the mark explains *this*
          // number — under a search, the overlap among what is shown (#206).
          overlap: overlappingMinutes(dayEntries),
        };
      })
      .concat(missedDays)
      .sort((a, b) => b.date.localeCompare(a.date));
  }, [filtered, allByDate, search, today, nowMinutes, workingHours, from, to, rangeLoading]);

  const visible = days.slice(0, visibleDays);
  const hidden = days.length - visible.length;

  // A ticket that can be a link is drawn as one, after the subtitle, so it is
  // left out of the text here rather than shown twice.
  const subtitleFor = (entry: TimeEntry): string => {
    const project = projectById.get(entry.projectId)?.name ?? "Unassigned";
    const task = byId(taskById, entry.taskId)?.name;
    const ticket = jiraTicketUrl(entry.jiraTicket) ? undefined : entry.jiraTicket;
    return [project, task, ticket].filter(Boolean).join(" · ");
  };

  const lastEntry = useMemo(
    () => [...entries].sort((a, b) => b.startTime.localeCompare(a.startTime))[0],
    [entries]
  );

  const [rounding, setRounding] = useExportRounding();
  const handleExport = () => exportToCSV(filtered, projects, tasks, buildExportFilename(from, to), rounding);

  return (
    <>
      <div className="page__head">
        <h1 className="page__title t-large-title">Timesheet</h1>
        <span className="t-subhead t-secondary">
          {formatMinutes(totalMinutes)} {totalPhrase(range.preset, from, to)}
        </span>
      </div>

      <div className="page__toolbar">
        <SegmentedControl
          ariaLabel="Date range"
          value={range.preset}
          onChange={(preset) => setRange((r) => ({ ...r, preset }))}
          options={PRESETS.map((preset) => ({ value: preset, label: RANGE_LABEL[preset] }))}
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
        <div className="page__toolbar-right">
          <input
            className="search"
            placeholder="Search entries"
            aria-label="Search descriptions, tasks and tickets"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      </div>

      {days.length === 0 ? (
        <div className="empty">
          <div className="empty__title t-title2">
            {projects.length === 0 ? "Time is tracked against a project" : "Nothing logged in this range"}
          </div>
          <p className="empty__body t-body">
            {projects.length === 0
              ? "Make one for the work you do most. You can rename it later, and archiving keeps its history."
              : lastEntry
                ? `Your last entry was ${friendlyDate(lastEntry.date)}. Widen the range, or log time you have already spent.`
                : "Nothing has been logged yet. Start the timer, or log time you have already spent."}
          </p>
          {projects.length === 0 ? (
            <button type="button" className="empty__action" onClick={onGoToProjects}>Create a project</button>
          ) : (
            <button
              type="button"
              className="empty__action"
              onClick={() => openSheet({ mode: "create", draft: defaultDraft(today, workingHours) })}
            >
              Log past time
            </button>
          )}
        </div>
      ) : (
        <>
          {visible.map((day) => (
            <div key={day.date} className="timesheet__group">
              <div className="timesheet__group-head">
                <span className="timesheet__group-day t-group-label">{friendlyDate(day.date)}</span>
                <span className="timesheet__group-total">
                  {formatMinutes(day.total)}
                  <OverlapMark minutes={day.overlap} />
                </span>
              </div>
              <ListCard>
                {day.rows.map((row) => {
                  if (row.kind === "gap") {
                    const { gap } = row;
                    // Only a day with nothing on it: a gap inside a worked day
                    // is a hole in what was logged, not a day to repeat.
                    const copyFrom = allByDate.has(day.date) ? null : previousWorkedDay(allByDate, day.date, from);
                    return (
                      <div key={`gap-${gap.startMin}`} className="list-gap-row">
                        <span className="gap-mark" />
                        <span className="timesheet__gap-text">
                          {formatMinutes(gap.endMin - gap.startMin)} untracked · {clockAt(gap.startMin)} – {clockAt(gap.endMin)}
                        </span>
                        {copyFrom && (
                          <Pill size="tiny" tone="quiet" onClick={() => copyDay(copyFrom, day.date)}>
                            Copy {weekdayOf(copyFrom)}
                          </Pill>
                        )}
                        <Pill
                          size="tiny"
                          onClick={() => openSheet({ mode: "create", draft: draftForSpan(day.date, gap.startMin, gap.endMin) })}
                        >
                          Fill it
                        </Pill>
                      </div>
                    );
                  }
                  const { entry } = row;
                  const running = !entry.endTime;
                  return (
                    <ListRow
                      key={entry.id}
                      color={projectById.get(entry.projectId)?.color}
                      title={
                        <>
                          {entry.description || subtitleFor(entry)}
                          {running && <span className="chip" style={{ marginLeft: 10 }}>Running</span>}
                        </>
                      }
                      subtitle={entry.description ? subtitleFor(entry) : undefined}
                      subtitleLink={entry.jiraTicket && jiraTicketUrl(entry.jiraTicket)
                        ? <JiraLink ticket={entry.jiraTicket} />
                        : undefined}
                      // From instants, never `now − start` as two minutes-of-day:
                      // that read 0m for a timer started before midnight and an
                      // hour out across a DST change (#186, the #87 class).
                      value={running
                        ? formatMinutes(Math.max(0, minutesBetween(entry.startTime, new Date(nowMs))))
                        : formatMinutes(entry.durationMinutes ?? 0)}
                      valueAccent={running}
                      meta={running
                        ? `from ${clockAt(minutesOfDay(entry.startTime))}`
                        : `${clockAt(minutesOfDay(entry.startTime))} – ${clockAt(minutesOfDay(entry.endTime!))}`}
                      onClick={running ? undefined : () => openSheet({ mode: "edit", draft: draftForEntry(entry), id: entry.id })}
                      ariaLabel={`Edit ${entry.description || subtitleFor(entry)}`}
                      hoverAction={running ? undefined : { label: "Continue", onClick: () => onContinue(entry), disabled: timerBusy }}
                    />
                  );
                })}
              </ListCard>
            </div>
          ))}
          {hidden > 0 && (
            <button type="button" className="projects__more" onClick={() => setVisibleDays((n) => n + INITIAL_VISIBLE_DAYS)}>
              Show {hidden} more {hidden === 1 ? "day" : "days"}
            </button>
          )}
        </>
      )}

      <FloatingActionBar
        hint={
          <>
            <span>{filtered.length} {filtered.length === 1 ? "entry" : "entries"} ·</span>
            <RoundingSelect value={rounding} onChange={setRounding} />
          </>
        }
      >
        <div style={{ display: "flex", gap: 12 }}>
          <Pill onClick={handleExport} disabled={filtered.length === 0}>Export CSV</Pill>
          <Pill tone="primary" onClick={() => openSheet({ mode: "create", draft: defaultDraft(today, workingHours) })}>
            Log time
          </Pill>
        </div>
      </FloatingActionBar>

      {sheet && (
        <EntrySheet
          key={sheet.nonce}
          mode={sheet.mode}
          initial={sheet.draft}
          entryId={sheet.id}
          projects={projects}
          tasks={tasks}
          entriesOnDate={entriesOnDate}
          workingHours={workingHours}
          nowMinutes={nowMinutes}
          onSave={(data, opts) => (sheet.id ? editEntry(sheet.id, data, opts) : createEntry(data))}
          onCreateRemainder={createEntry}
          onDelete={sheet.id ? () => { deleteEntry(sheet.id!); setSheet(null); } : undefined}
          // A save still in flight when "Fill it" replaced this sheet closes
          // *this* one when it lands, not whichever is open by then.
          onClose={() => setSheet((current) => (current === sheet ? null : current))}
          onLoadTasksForProject={loadTasksForProject}
          onAddTask={addTask}
          onFillGap={(date, startMin, endMin) =>
            openSheet({ mode: "create", draft: draftForSpan(date, startMin, endMin) })}
        />
      )}
    </>
  );
};

/**
 * A new manual entry defaults to the last full hour inside working hours —
 * the span somebody is most often catching up on.
 *
 * The "has today got a last hour yet" test is against the clock, not against
 * the arithmetic below: clamping first made `end` at least
 * `startMin + 60` for any sane configuration, so the fallback only ever fired
 * on a degenerate window and somebody opening the sheet at 07:00 on a
 * 09:00–17:00 day was handed 09:00–10:00 — an hour that has not happened.
 */
function defaultDraft(today: string, workingHours: WorkingHours): EntryDraft {
  const now = minutesOfDay(new Date().toISOString());
  if (now < workingHours.startMin + 60) {
    return draftForSpan(addDaysStr(today, -1), workingHours.endMin - 60, workingHours.endMin);
  }
  const end = Math.min(workingHours.endMin, Math.floor(now / 60) * 60);
  return draftForSpan(today, Math.max(workingHours.startMin, end - 60), end);
}
