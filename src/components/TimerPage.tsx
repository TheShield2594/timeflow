import React, { useEffect, useMemo, useRef, useState } from "react";
import type { TimeEntry, TimerState } from "../types";
import { formatElapsed, formatMinutes } from "../hooks";
import { useData } from "../contexts/DataContext";
import { overlappingMinutes } from "../utils/overlaps";
import { OverlapMark } from "./OverlapMark";
import { useToday } from "../hooks/useToday";
import { useShortcuts } from "../hooks/useShortcuts";
import { useEntriesOnDate } from "../hooks/useEntriesOnDate";
import { useElapsed } from "../hooks/useElapsed";
import { useRangeRequest } from "../contexts/DataRangeContext";
import type { WorkingHours } from "../hooks/useWorkingHours";
import {
  DATE_LOCALE, addDaysStr, minutesOfDay, weekStartStr, clockAt,
} from "../utils/dates";
import { findUntrackedGaps } from "../utils/gaps";
import { DEFAULT_PROJECT_COLOR } from "../utils/colors";
import { indexById } from "../utils/entityIndex";
import { recentPairs } from "../utils/recents";
import { DayBar } from "./DayBar";
import { Dropdown } from "./Dropdown";
import { ListCard, ListRow } from "./ListCard";
import { WeekRail } from "./WeekRail";
import { Pill } from "./Pill";
import { EntrySheet, draftForEntry, draftForSpan, draftForNow, type EntryDraft, type EntrySaveData } from "./EntrySheet";

/** Minutes since local midnight, re-read once a minute so the day bar's
 *  running segment and the gap search stay current without a 1Hz tick. */
function useNowMinutes(): number {
  const [now, setNow] = useState(() => minutesOfDay(new Date().toISOString()));
  useEffect(() => {
    const handle = setInterval(() => setNow(minutesOfDay(new Date().toISOString())), 30_000);
    return () => clearInterval(handle);
  }, []);
  return now;
}

/**
 * Elapsed time as words, quantised to whole minutes.
 *
 * Both halves matter for the live region (#99): "00:05:00" is read out as a
 * string of digits and colons, and anything finer than a minute would re-fire
 * the announcement every second — an announcement storm that makes the app
 * unusable rather than accessible.
 */
function spokenDuration(totalSeconds: number): string {
  const totalMinutes = Math.floor(totalSeconds / 60);
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  const parts: string[] = [];
  if (h > 0) parts.push(`${h} hour${h === 1 ? "" : "s"}`);
  if (m > 0 || h === 0) parts.push(`${m} minute${m === 1 ? "" : "s"}`);
  return parts.join(" ");
}

export interface TimerDraft {
  projectId: string;
  /** Set only by picking a recent project · task pair; null otherwise. The
   *  timer still never asks you to name a task before the work. */
  taskId?: string | null;
  description: string;
}

const recentKey = (projectId: string, taskId: string) => `recent:${projectId}|${taskId}`;

interface Props {
  timer: TimerState;
  /** What the user has picked but not started yet. Held by the shell so
   *  walking to Projects and back doesn't lose the selection. */
  draft: TimerDraft;
  onDraftChange: (patch: Partial<TimerDraft>) => void;
  onStart: () => void;
  onStop: () => void;
  onRetryStop: (endIso: string) => void;
  onUpdate: (patch: { description?: string }) => void;
  /** Bumped by the shell when Start was pressed with no project chosen. */
  focusProjectNonce: number;
  targetHours: number;
  onSetTarget: (hours: number) => void;
  workingHours: WorkingHours;
  onContinue: (entry: TimeEntry) => void;
  timerBusy: boolean;
  onGoToProjects?: () => void;
  /** Keyboard hint text for the primary action, e.g. "⌘ .". */
  shortcutHint: string;
}

/**
 * The app's landing page: one clock, one action, and below the fold the day
 * and the week that clock belongs to.
 *
 * It absorbs what used to be a separate Overview page, so its range request is
 * this week rather than Overview's twelve — the rail reports one week, and
 * loading a quarter to draw seven bars was the largest read in the app.
 */
export const TimerPage: React.FC<Props> = ({
  timer, draft, onDraftChange, onStart, onStop, onRetryStop, onUpdate,
  focusProjectNonce, targetHours, onSetTarget, workingHours, onContinue,
  timerBusy, onGoToProjects, shortcutHint,
}) => {
  const { entries, projects, tasks, createEntry, editEntry, deleteEntry, loadTasksForProject, addTask } = useData();
  const entriesOnDate = useEntriesOnDate();
  const today = useToday();
  const nowMinutes = useNowMinutes();
  const running = useElapsed(timer.startTime, timer.isRunning);
  /**
   * A failed stop leaves `isRunning` false with the start time and the
   * attempted end both still held, so the clock freezes at the length the
   * entry actually had rather than resetting to zero — the hero is still
   * about that session, and the retry will save exactly this span.
   */
  const elapsed = timer.pendingStopAt && timer.startTime
    ? Math.max(0, Math.round((new Date(timer.pendingStopAt).getTime() - new Date(timer.startTime).getTime()) / 1000))
    : running;
  // `id` set = editing that entry; unset = logging past time. Same sheet as the
  // Timesheet's, so a row opens the same way on both pages.
  const [sheet, setSheet] = useState<{ draft: EntryDraft; id?: string } | null>(null);
  const [needsProject, setNeedsProject] = useState(false);
  const projectRef = useRef<HTMLButtonElement>(null);

  const weekStart = weekStartStr(today);
  useRangeRequest("timer", weekStart, addDaysStr(weekStart, 6));

  // Start with no project picked focuses the picker and flashes the hint
  // rather than disabling the button. A greyed-out primary action reads as a
  // broken app; this reads as an instruction.
  useEffect(() => {
    if (focusProjectNonce === 0) return;
    projectRef.current?.focus();
    setNeedsProject(true);
    const handle = setTimeout(() => setNeedsProject(false), 4000);
    return () => clearTimeout(handle);
  }, [focusProjectNonce]);

  const projectById = useMemo(() => indexById(projects), [projects]);
  const taskById = useMemo(() => indexById(tasks), [tasks]);

  const todayEntries = useMemo(() => entries.filter((e) => e.date === today), [entries, today]);
  const completedToday = useMemo(
    () => todayEntries
      .filter((e) => e.id !== timer.draftEntryId && e.endTime)
      .sort((a, b) => b.startTime.localeCompare(a.startTime)),
    [todayEntries, timer.draftEntryId]
  );

  const trackedMinutes = useMemo(
    () => todayEntries.reduce((sum, e) => sum + (e.durationMinutes || 0), 0),
    [todayEntries]
  );
  const overlapMinutes = useMemo(() => overlappingMinutes(todayEntries), [todayEntries]);
  const gaps = useMemo(() => findUntrackedGaps({
    entries: todayEntries, date: today, nowMinutes, upperBoundMin: nowMinutes,
    workDayStartMin: workingHours.startMin,
    workDayEndMin: workingHours.endMin,
    gapMustExceedMinutes: workingHours.gapMustExceedMinutes,
  }), [todayEntries, today, nowMinutes, workingHours]);
  const untrackedMinutes = gaps.reduce((sum, g) => sum + (g.endMin - g.startMin), 0);

  // Monday-first minutes per weekday for the rail.
  const dailyMinutes = useMemo(() => {
    const days = Array.from({ length: 7 }, (_, i) => addDaysStr(weekStart, i));
    return days.map((date) =>
      entries.filter((e) => e.date === date).reduce((sum, e) => sum + (e.durationMinutes || 0), 0)
    );
  }, [entries, weekStart]);
  const weekMinutes = dailyMinutes.reduce((a, b) => a + b, 0);
  const todayIndex = Math.max(0, Math.min(6, Math.round(
    (new Date(`${today}T00:00:00`).getTime() - new Date(`${weekStart}T00:00:00`).getTime()) / 86_400_000
  )));

  // The most recent thing worked on before today, offered where the timer is
  // rather than below the fold — restarting yesterday's work is the single
  // most common way a session begins.
  const resumeEntry = useMemo(() => {
    const past = entries
      .filter((e) => e.date < today && e.endTime)
      .sort((a, b) => b.startTime.localeCompare(a.startTime));
    return past[0] ?? null;
  }, [entries, today]);

  const activeProject = projectById.get(timer.isRunning ? (timer.projectId ?? "") : draft.projectId);
  const subtitleFor = (entry: TimeEntry): string => {
    const project = projectById.get(entry.projectId)?.name ?? "Unassigned";
    const task = entry.taskId ? taskById.get(entry.taskId)?.name : undefined;
    return task ? `${project} · ${task}` : project;
  };

  const recents = useMemo(() => recentPairs(entries, projects, tasks), [entries, projects, tasks]);
  const pickerOptions = useMemo(() => {
    const dot = (id: string) => projectById.get(id)?.color || DEFAULT_PROJECT_COLOR;
    const recent = recents.map((r, i) => ({
      value: recentKey(r.projectId, r.taskId),
      label: r.label,
      color: dot(r.projectId),
      dividerAfter: i === recents.length - 1,
    }));
    const all = projects.filter((p) => p.isActive).map((p) => ({ value: p.id, label: p.name, color: dot(p.id) }));
    return [...recent, ...all];
  }, [recents, projects, projectById]);

  const openSheet = (startMin: number, endMin: number) =>
    setSheet({ draft: draftForSpan(today, startMin, endMin, draft.projectId || timer.projectId || "") });

  useShortcuts({ n: () => setSheet({ draft: draftForNow(today, workingHours) }) });

  // The chord is shown as a visual hint beside the button, which a screen
  // reader skips; aria-keyshortcuts is what announces it on the button itself.
  const timerKeys = shortcutHint.includes("⌘") ? "Meta+." : "Control+.";

  const dateLabel = new Date(`${today}T00:00:00`).toLocaleDateString(DATE_LOCALE, {
    weekday: "long", day: "numeric", month: "long",
  });

  const handleSheetSave = async (data: EntrySaveData, opts?: { undoable?: boolean }) =>
    sheet?.id ? editEntry(sheet.id, data, opts) : createEntry(data);

  return (
    <>
      <div className="page__head">
        <h1 className="page__title t-large-title">Today</h1>
        <span className="t-subhead t-secondary">{dateLabel}</span>
      </div>

      {/* ── Hero ───────────────────────────────────────────────────────── */}
      <div className="timer-hero">
        {timer.pendingStopAt ? (
          <div className="timer-hero__eyebrow timer-hero__eyebrow--error t-group-label">Not saved</div>
        ) : timer.isRunning ? (
          <div className="timer-hero__eyebrow t-group-label">
            <span className="timer-hero__pulse" />
            Running
          </div>
        ) : (
          <div className="timer-hero__eyebrow timer-hero__eyebrow--idle t-group-label">Not running</div>
        )}

        <div className="timer-hero__row">
          <div className="timer-hero__left">
            <div className={`timer-hero__clock t-timer${timer.isRunning || timer.pendingStopAt ? "" : " timer-hero__clock--idle"}`}>
              {formatElapsed(elapsed)}
            </div>

            {timer.pendingStopAt ? (
              /* A failed save takes over the hero instead of becoming a toast:
                 the clock is still the subject, and the one action changes. */
              <p className="timer-hero__explain t-body">
                Stopped at {clockAt(minutesOfDay(timer.pendingStopAt))}. Dataverse didn&rsquo;t answer —
                retrying keeps that end time, not the current one.
              </p>
            ) : timer.isRunning ? (
              <>
                {/* Styled as the Title 2 the mock shows, but still an input:
                    a session runs for hours, and the description is the one
                    field somebody notices they got wrong halfway through. */}
                <input
                  className="timer-hero__desc t-title2"
                  aria-label="What are you working on?"
                  placeholder="Untitled work"
                  value={timer.description}
                  onChange={(e) => onUpdate({ description: e.target.value })}
                />
                <div className="timer-hero__meta">
                  <span className="dot" style={{ "--pc": activeProject?.color || DEFAULT_PROJECT_COLOR } as React.CSSProperties} />
                  <span>{activeProject?.name ?? "No project"}</span>
                  <span aria-hidden="true">·</span>
                  <span>started {timer.startTime ? clockAt(minutesOfDay(timer.startTime)) : "—"}</span>
                </div>
              </>
            ) : (
              <div className="timer-hero__idle-row">
                <Dropdown
                  ref={projectRef}
                  variant="chip"
                  ariaLabel="Project"
                  placeholder="Pick a project"
                  value={draft.projectId && draft.taskId ? recentKey(draft.projectId, draft.taskId) : draft.projectId}
                  onChange={(picked) => {
                    const pair = recents.find((r) => recentKey(r.projectId, r.taskId) === picked);
                    const projectId = pair ? pair.projectId : picked;
                    onDraftChange({ projectId, taskId: pair ? pair.taskId : null });
                    setNeedsProject(false);
                    if (projectId) loadTasksForProject(projectId);
                  }}
                  options={pickerOptions}
                />
                <input
                  className="timer-hero__desc-input"
                  placeholder="What are you working on?"
                  aria-label="What are you working on?"
                  value={draft.description}
                  onChange={(e) => onDraftChange({ description: e.target.value })}
                />
              </div>
            )}
          </div>

          <div className="timer-hero__actions">
            <span className="timer-hero__shortcut" aria-hidden="true">{shortcutHint}</span>
            {timer.pendingStopAt ? (
              <Pill tone="primary" size="hero" aria-keyshortcuts={timerKeys} onClick={() => onRetryStop(timer.pendingStopAt!)}>Retry save</Pill>
            ) : timer.isRunning ? (
              <Pill tone="primary" size="hero" aria-keyshortcuts={timerKeys} onClick={onStop}>Stop</Pill>
            ) : (
              <Pill tone="primary" size="hero" aria-keyshortcuts={timerKeys} onClick={onStart}>Start</Pill>
            )}
          </div>
        </div>

        {needsProject && <div className="timer-hero__hint" role="status">Pick a project first.</div>}

        {/* The only path by which a non-visual user learns the timer's state:
            the digits are a div, and the button's label is the verb. */}
        <div className="visually-hidden" role="status" aria-live="polite">
          {timer.isRunning ? `Timer running, ${spokenDuration(elapsed)} elapsed` : ""}
        </div>
      </div>

      <div className="page__rule timer-page__rule" />

      <div className="timer-page__cols">
        <div>
          {completedToday.length > 0 || timer.isRunning ? (
            <>
              <div className="timer-page__day-head">
                <span className="t-title2">
                  {formatMinutes(trackedMinutes)} tracked
                  <OverlapMark minutes={overlapMinutes} />
                </span>
                {gaps.length > 0 && (
                  <span className="t-subhead t-secondary">
                    {gaps.length} {gaps.length === 1 ? "gap" : "gaps"} · {formatMinutes(untrackedMinutes)} untracked
                  </span>
                )}
              </div>
              <DayBar
                entries={todayEntries}
                projects={projects}
                date={today}
                nowMinutes={nowMinutes}
                workingHours={workingHours}
                upperBoundMin={nowMinutes}
                runningEntryId={timer.draftEntryId}
                onFillGap={openSheet}
                onDragFill={openSheet}
              />
              <div className="timer-page__section-title t-title2">Entries</div>
              {completedToday.length > 0 ? (
                <ListCard>
                  {completedToday.map((entry) => (
                    <ListRow
                      key={entry.id}
                      color={projectById.get(entry.projectId)?.color}
                      title={entry.description || subtitleFor(entry)}
                      subtitle={entry.description ? subtitleFor(entry) : undefined}
                      value={formatMinutes(entry.durationMinutes ?? 0)}
                      meta={`${clockAt(minutesOfDay(entry.startTime))} – ${entry.endTime ? clockAt(minutesOfDay(entry.endTime)) : "…"}`}
                      onClick={() => setSheet({ draft: draftForEntry(entry), id: entry.id })}
                      ariaLabel={`Edit ${entry.description || subtitleFor(entry)}`}
                      hoverAction={{ label: "Continue", onClick: () => onContinue(entry), disabled: timerBusy }}
                    />
                  ))}
                </ListCard>
              ) : (
                <p className="empty__body t-body">
                  Nothing finished yet today — the entry above is still running.
                </p>
              )}
            </>
          ) : (
            <>
              <DayBar
                entries={[]}
                projects={projects}
                date={today}
                nowMinutes={nowMinutes}
                workingHours={workingHours}
                upperBoundMin={nowMinutes}
                onDragFill={openSheet}
              />
              <div className="empty">
                <div className="empty__title t-title2">Nothing logged today</div>
                <p className="empty__body t-body">
                  {projects.length === 0
                    ? "Time is tracked against a project, and there aren't any yet. Make one for the work you do most — you can rename it later, and archiving keeps its history."
                    : "Pick a project and press Start — the bar above fills as you work. To record time you have already spent, drag across the bar."}
                </p>
                {projects.length === 0 ? (
                  <button type="button" className="empty__action" onClick={onGoToProjects}>Create a project</button>
                ) : (
                  <button
                    type="button"
                    className="empty__action"
                    onClick={() => openSheet(workingHours.startMin, Math.min(workingHours.endMin, workingHours.startMin + 60))}
                  >
                    Log past time
                  </button>
                )}
              </div>

              {resumeEntry && (
                <>
                  <div className="page__rule" style={{ margin: "32px 0 22px" }} />
                  <div className="t-group-label t-secondary" style={{ marginBottom: 10 }}>
                    {resumeEntry.date === addDaysStr(today, -1) ? "Yesterday you worked on" : "You last worked on"}
                  </div>
                  <ListCard>
                    <ListRow
                      color={projectById.get(resumeEntry.projectId)?.color}
                      title={resumeEntry.description || subtitleFor(resumeEntry)}
                      subtitle={resumeEntry.description ? subtitleFor(resumeEntry) : undefined}
                      action={
                        <Pill size="row" onClick={() => onContinue(resumeEntry)} disabled={timerBusy}>
                          Start
                        </Pill>
                      }
                    />
                  </ListCard>
                </>
              )}
            </>
          )}
        </div>

        <WeekRail
          dailyMinutes={dailyMinutes}
          weekMinutes={weekMinutes}
          targetHours={targetHours}
          todayIndex={todayIndex}
          onSetTarget={onSetTarget}
        />
      </div>

      {sheet && (
        <EntrySheet
          key={sheet.id ?? "new"}
          mode={sheet.id ? "edit" : "create"}
          initial={sheet.draft}
          entryId={sheet.id}
          projects={projects}
          tasks={tasks}
          entriesOnDate={entriesOnDate}
          workingHours={workingHours}
          nowMinutes={nowMinutes}
          onSave={handleSheetSave}
          onCreateRemainder={createEntry}
          onDelete={sheet.id ? () => { deleteEntry(sheet.id!); setSheet(null); } : undefined}
          onClose={() => setSheet(null)}
          onLoadTasksForProject={loadTasksForProject}
          onAddTask={addTask}
        />
      )}
    </>
  );
};
