import React, { useEffect, useMemo, useRef, useState } from "react";
import type { Project, Task, TimeEntry } from "../types";
import { formatMinutes, parseRatioInput } from "../hooks";
import {
  DATE_LOCALE, MINUTES_PER_DAY, addDaysStr, clockAt, isoAtMinutes, localDateStr, minutesOfDay,
  timeInputAt,
} from "../utils/dates";
import { isDirtyDraft, findDuplicateTask, DuplicateTaskError } from "../utils/forms";
import { findUntrackedGaps, type Gap } from "../utils/gaps";
import { findOverlapping } from "../utils/overlaps";
import { useToast } from "../contexts/ToastContext";
import type { WorkingHours } from "../hooks/useWorkingHours";
import { DayBar } from "./DayBar";
import { Sheet } from "./Sheet";
import { Pill } from "./Pill";
import { jiraTicketUrl } from "../utils/jira";

export interface EntryDraft {
  date: string;
  startTime: string; // HH:MM
  endTime: string;   // HH:MM
  description: string;
  projectId: string;
  taskId: string;
  jiraTicket: string;
  ratio: string;
}

/** Normalised payload handed back on save — times are ISO, duration computed. */
export interface EntrySaveData {
  date: string;
  startTime: string;
  endTime: string;
  durationMinutes: number;
  description?: string;
  projectId: string;
  taskId?: string;
  jiraTicket?: string;
  ratio?: number;
}

export type SheetMode = "stop" | "edit" | "create";

interface Props {
  mode: SheetMode;
  /** Overrides the sheet's own heading — the calendar's "Log all" run names
   *  its position in the queue here. */
  title?: string;
  initial: EntryDraft;
  projects: Project[];
  tasks: Task[];
  /**
   * Entries on a given date, or null when that date is outside the window the
   * app has loaded. Called with the *draft's* date rather than the one the
   * sheet opened on, so the day bar and the gap nudge follow the date field
   * (#151); `useEntriesOnDate` is the caller's side of this.
   *
   * Null and "no entries" are different answers on purpose: a day that was
   * never fetched must not be drawn as a day nobody worked.
   */
  entriesOnDate: (date: string) => TimeEntry[] | null;
  workingHours: WorkingHours;
  nowMinutes: number;
  /** The record this sheet is about, so the bar can draw it in the accent. */
  entryId?: string;
  /**
   * The second argument says whether this write may offer Undo. The first
   * half of a midnight split may not: taking it back while the second half is
   * still saving would restore the original span under the new remainder, and
   * count those hours twice (#205).
   */
  onSave: (data: EntrySaveData, opts?: { undoable?: boolean }) => Promise<unknown>;
  /**
   * Writes the after-midnight half of an overnight split, which is always a
   * *new* record.
   *
   * Separate from onSave, and required, because in edit and stop mode onSave
   * means "update this entry": sending both halves through it wrote the
   * second over the first, so splitting 8 PM–2 AM left only 12 AM–2 AM and
   * four hours fell out of the record under a "Saved" toast. A sheet that
   * creates passes the same function twice; one that edits cannot.
   */
  onCreateRemainder: (data: EntrySaveData) => Promise<unknown>;
  /**
   * Fired once the entry is *completely* saved, just before onClose.
   *
   * Distinct from onSave because the overnight-split path calls onSave twice,
   * one half at a time. A caller that treats a single onSave resolving as
   * "done" would act on a half-saved entry if the second call then failed.
   */
  onSaved?: () => void;
  /** Stop mode: discard the entry that was just saved. Edit mode: delete it.
   *  Both delete immediately and offer undo — see the footer. */
  onDelete?: () => void;
  onClose: () => void;
  onLoadTasksForProject?: (projectId: string) => void;
  onAddTask?: (data: Omit<Task, "id">) => Promise<Task>;
  /** Open a second sheet on the gap this entry left behind. Takes the date the
   *  gap was found on — which is the draft's, not the sheet's opening date,
   *  now that the date is editable. */
  onFillGap?: (date: string, startMin: number, endMin: number) => void;
}

function timeToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

const TITLE: Record<SheetMode, string> = {
  stop: "Save entry",
  edit: "Edit entry",
  create: "Log time",
};

export const EntrySheet: React.FC<Props> = ({
  mode, title, initial, projects, tasks, entriesOnDate, workingHours, nowMinutes, entryId,
  onSave, onCreateRemainder, onSaved, onDelete, onClose, onLoadTasksForProject, onAddTask, onFillGap,
}) => {
  const [draft, setDraft] = useState<EntryDraft>(initial);
  const [saving, setSaving] = useState(false);
  const toast = useToast();
  // The draft as it was when the sheet opened. A ref, not the `initial` prop:
  // the prop is re-created by the parent on every render, and `draft` is
  // seeded from it exactly once, so this is the only stable pristine copy.
  const pristine = useRef(initial);
  const [addingTask, setAddingTask] = useState(false);
  const [newTaskName, setNewTaskName] = useState("");
  // Whether the task field is open, mirrored in a ref: state drives the
  // render, this answers "is it still unclaimed?" from inside a promise that
  // may settle after the user has moved on. Opens and closes go through
  // `openTaskField` so the flag and the name can never disagree.
  const taskFieldOpen = useRef(false);
  const addTaskButton = useRef<HTMLButtonElement>(null);
  const openTaskField = (open: boolean, name = "") => {
    taskFieldOpen.current = open;
    setAddingTask(open);
    setNewTaskName(name);
  };
  // null = no overnight conflict; 'ask' = choice pending; 'keep' = end is next
  // day; 'split' = save two entries either side of midnight.
  const [overnightMode, setOvernightMode] = useState<"ask" | "keep" | "split" | null>(null);

  // Active tasks only — except the entry's current task, which stays listed
  // even if deactivated so editing an old entry doesn't silently clear it.
  const projectTasks = useMemo(
    () => tasks.filter((t) => t.projectId === draft.projectId && (t.isActive || t.id === draft.taskId)),
    [tasks, draft.projectId, draft.taskId]
  );

  useEffect(() => {
    if (draft.projectId) onLoadTasksForProject?.(draft.projectId);
  }, [draft.projectId, onLoadTasksForProject]);

  // Editing any field that defines the already-saved half's time span
  // invalidates the split bookkeeping below.
  const splitFirstSaved = useRef(false);
  const set = (patch: Partial<EntryDraft>) => {
    if (patch.date !== undefined || patch.startTime !== undefined || patch.endTime !== undefined) {
      splitFirstSaved.current = false;
    }
    setDraft((d) => ({ ...d, ...patch }));
  };

  /**
   * The day the sheet is currently describing. Recomputed from `draft.date`,
   * so re-dating an entry moves the bar and the nudge with it instead of
   * leaving them describing the day the sheet opened on.
   */
  const dayEntries = useMemo(() => entriesOnDate(draft.date), [entriesOnDate, draft.date]);

  const isOvernightConflict = !!(
    draft.startTime && draft.endTime && draft.endTime !== "00:00" &&
    timeToMinutes(draft.endTime) < timeToMinutes(draft.startTime)
  );
  useEffect(() => {
    if (isOvernightConflict && overnightMode === null) setOvernightMode("ask");
    if (!isOvernightConflict) setOvernightMode(null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOvernightConflict]);

  // An end of 00:00, or a "keep"/"split" choice, means end is the next
  // calendar day. Walk the calendar rather than adding 24h of milliseconds,
  // which is an hour off across a DST transition.
  const endsNextDay = draft.endTime === "00:00" || overnightMode === "keep" || overnightMode === "split";

  // Memoized because the two memos below depend on them: a fresh Date on every
  // render would make every dependent recompute on every keystroke, and the
  // day bar rebuilds a whole day's geometry.
  const startDt = useMemo(
    () => (draft.date && draft.startTime ? new Date(`${draft.date}T${draft.startTime}:00`) : null),
    [draft.date, draft.startTime]
  );
  const endDt = useMemo(
    () => (draft.date && draft.endTime
      ? new Date(`${endsNextDay ? addDaysStr(draft.date, 1) : draft.date}T${draft.endTime}:00`)
      : null),
    [draft.date, draft.endTime, endsNextDay]
  );
  const durationMinutes = startDt && endDt ? Math.round((endDt.getTime() - startDt.getTime()) / 60000) : null;

  /**
   * Only the modes that can edit the time can produce a bad one.
   *
   * A stop sheet opens over a span the clock already decided, and `stopAt`
   * saves anything that rounds to a minute — so a 40-second session can read
   * 10:00–10:00 in fields that only hold the minute. Gating Save on that left
   * the one sheet whose entry is *already saved* unable to commit a correction
   * to its own description.
   */
  const timeError = mode !== "stop" && durationMinutes !== null && durationMinutes <= 0 && overnightMode !== "ask"
    ? "End time must be after the start time."
    : null;
  // The date field can be cleared, and an empty one produces no instants at
  // all — say so rather than leaving Save inert with nothing explaining why.
  const dateError = !draft.date ? "Pick a date." : null;
  // Save's last silent gate. The date and time errors above say their own
  // piece; without a project there was nothing on screen explaining why Save
  // stayed inert.
  const projectError = !draft.projectId ? "Pick a project." : null;
  const canSave = !!draft.projectId && !!startDt && !!endDt && !timeError && !dateError
    && overnightMode !== "ask" && !saving;

  /**
   * The bar shows the day *including* this entry as it currently reads in the
   * form, not as it was stored — so dragging an end time in the Time row moves
   * the accent block while you watch.
   */
  const barEntries = useMemo(() => {
    const others = (dayEntries ?? []).filter((e) => e.id !== entryId);
    if (!startDt || !endDt || durationMinutes === null || durationMinutes <= 0) return others;
    const preview: TimeEntry = {
      id: entryId ?? "__draft__",
      projectId: draft.projectId,
      taskId: draft.taskId || undefined,
      description: draft.description,
      startTime: startDt.toISOString(),
      endTime: endDt.toISOString(),
      durationMinutes,
      date: draft.date,
      userId: "", userDisplayName: "",
    };
    return [...others, preview];
  }, [dayEntries, entryId, startDt, endDt, durationMinutes, draft.projectId, draft.taskId, draft.description, draft.date]);

  /**
   * The entry this one would share time with, said once and never blocking
   * (#206). Two things at once is sometimes true; double-counting it without
   * a word is not. Entries are filed under the date they start, so the
   * previous day's are candidates too (one running past midnight reaches into
   * this one), and so are the next day's when this draft runs past midnight.
   * findOverlapping compares instants, so the extra days only ever add real
   * overlaps.
   */
  const overlapNote = useMemo(() => {
    if (!startDt || !endDt || durationMinutes === null || durationMinutes <= 0 || !dayEntries) return null;
    const candidates = [
      ...(entriesOnDate(addDaysStr(draft.date, -1)) ?? []),
      ...dayEntries,
      ...(endsNextDay ? entriesOnDate(addDaysStr(draft.date, 1)) ?? [] : []),
    ];
    const hits = findOverlapping(startDt, endDt, candidates, entryId);
    if (hits.length === 0) return null;
    const first = hits[0];
    const name = first.description?.trim() || projects.find((p) => p.id === first.projectId)?.name || "another entry";
    const span = `${clockAt(minutesOfDay(first.startTime))}–${clockAt(minutesOfDay(first.endTime!))}`;
    const more = hits.length > 1 ? `, and ${hits.length - 1} more` : "";
    return `Overlaps ${name}, ${span}${more}.`;
  }, [startDt, endDt, durationMinutes, dayEntries, endsNextDay, entriesOnDate, draft.date, entryId, projects]);

  // Today is capped at the current minute so the rest of it isn't offered
  // before it has happened; a past day is fair game to its own end, and
  // reading today's clock onto it would invent an untracked afternoon.
  const isToday = draft.date === localDateStr();
  const dayEnd = isToday ? nowMinutes : MINUTES_PER_DAY;

  /**
   * The one gap worth mentioning: the nearest hole to this entry, preferring
   * the one before it, because the time somebody forgot is almost always the
   * time just before the thing they remembered to track.
   */
  const nudge = useMemo(() => {
    if (!startDt || !dayEntries) return null;
    const gaps: Gap[] = findUntrackedGaps({
      entries: barEntries, date: draft.date,
      nowMinutes: dayEnd,
      upperBoundMin: isToday ? nowMinutes : undefined,
      workDayStartMin: workingHours.startMin,
      workDayEndMin: workingHours.endMin,
      gapMustExceedMinutes: workingHours.gapMustExceedMinutes,
    });
    if (gaps.length === 0) return null;
    const startMin = minutesOfDay(startDt.toISOString());
    const before = gaps.filter((g) => g.endMin <= startMin).pop();
    const gap = before ?? gaps[0];
    return { gap, when: gap.endMin <= startMin ? "earlier" : "later" };
  }, [barEntries, dayEntries, draft.date, dayEnd, isToday, nowMinutes, startDt, workingHours]);

  const activeProject = projects.find((p) => p.id === draft.projectId);

  const handleCreateTask = async () => {
    const name = newTaskName.trim();
    if (!name || !draft.projectId || !onAddTask) {
      // An empty field is somebody changing their mind, not a task waiting
      // to be named.
      openTaskField(false);
      return;
    }
    // Cleared *before* the await: Enter pressed twice, or Enter and then the
    // Add button, must not send the same name twice while the first request
    // is still in flight.
    openTaskField(false);
    // The task is already there: pick it rather than file a second one under
    // the same name (#197).
    const duplicate = findDuplicateTask(tasks.filter((t) => t.projectId === draft.projectId), name);
    if (duplicate) {
      set({ taskId: duplicate.id });
      return;
    }
    try {
      const task = await onAddTask({ projectId: draft.projectId, name, isActive: true });
      set({ taskId: task.id });
    } catch (err) {
      // The server already had it (the local list was partial): same outcome
      // as the local check above, so pick it.
      if (err instanceof DuplicateTaskError) {
        set({ taskId: err.existing.id });
        return;
      }
      // Toasted upstream — and the field reopens holding what was typed. The
      // clear above is what closes the double-submit path; a write that
      // *failed* left nothing to duplicate, so nothing is traded by handing
      // the name back (#153).
      //
      // Unless the user has since started naming something else: a failure
      // that arrives after they moved on must not overwrite what is in front
      // of them now.
      if (!taskFieldOpen.current) openTaskField(true, name);
    }
  };

  const handleSave = async () => {
    if (!canSave || !startDt || !endDt) return;
    setSaving(true);
    const common = {
      description: draft.description.trim() || undefined,
      projectId: draft.projectId,
      taskId: draft.taskId || undefined,
      jiraTicket: draft.jiraTicket.trim() || undefined,
      ratio: parseRatioInput(draft.ratio),
    };
    try {
      if (overnightMode === "split") {
        // Midnight at the end of the start date = 00:00 on the next calendar
        // day, computed on the calendar so it stays exact on DST days.
        const nextDay = addDaysStr(draft.date, 1);
        const midnight = new Date(`${nextDay}T00:00:00`).getTime();
        const midnightIso = new Date(midnight).toISOString();
        // Skip the first half if a previous attempt already saved it and only
        // the second half failed — retrying must not duplicate it.
        //
        // That only holds for a create. When the sheet is editing a record
        // the first half is an update of it, which is safe to repeat — and
        // has to be, or a project changed between the failure and the retry
        // would reach the new half and not the one already written.
        if (entryId || !splitFirstSaved.current) {
          await onSave({
            ...common, date: draft.date,
            startTime: startDt.toISOString(), endTime: midnightIso,
            durationMinutes: Math.round((midnight - startDt.getTime()) / 60000),
          }, { undoable: false });
          splitFirstSaved.current = true;
        }
        await onCreateRemainder({
          ...common, date: nextDay,
          startTime: midnightIso, endTime: endDt.toISOString(),
          durationMinutes: Math.round((endDt.getTime() - midnight) / 60000),
        });
        // The first half was written without an Undo offer (see onSave), so
        // say once that the split happened; the user undoes a split by
        // deleting the half they don't want (#205).
        if (entryId) toast("Split at midnight into two entries.", "success");
      } else {
        await onSave({
          ...common, date: draft.date,
          startTime: startDt.toISOString(), endTime: endDt.toISOString(),
          durationMinutes: durationMinutes!,
        });
      }
      // Both halves are in by here, so this is the only place that can
      // honestly claim the entry was saved.
      onSaved?.();
      onClose();
    } catch {
      // The data hooks already toast the failure; keep the sheet open to retry.
    } finally {
      setSaving(false);
    }
  };

  const headlineDuration = durationMinutes !== null && durationMinutes >= 0
    ? formatMinutes(durationMinutes)
    : "—";
  const dateLabel = draft.date
    ? new Date(`${draft.date}T00:00:00`).toLocaleDateString(DATE_LOCALE, {
      weekday: "long", day: "numeric", month: "long",
    })
    : "No date";
  // Draft times are "HH:MM" because that is what <input type="time"> takes;
  // the heading reads them back on the user's clock.
  const timeLabel = (hhmm: string) => (hhmm ? clockAt(timeToMinutes(hhmm)) : "—");

  return (
    <Sheet
      label={title ?? TITLE[mode]}
      onClose={() => { if (!saving) onClose(); }}
      busy={saving}
      keepOnBackdropClick={isDirtyDraft(draft, pristine.current)}
      /* The stop sheet sits over an entry that is already saved, and closing
         it says so ("Saved 1h 24m to …"). Once it holds a correction, that
         toast would be reporting a save that just dropped the correction, so
         Esc waits for Save instead. Edit and create keep Esc as Cancel. */
      keepOnEscape={mode === "stop" && isDirtyDraft(draft, pristine.current)}
    >
      <div className="t-large-title">{headlineDuration}</div>
      <div className="sheet__meta t-subhead">
        {timeLabel(draft.startTime)} – {timeLabel(draft.endTime)}{endsNextDay ? " (next day)" : ""} · {dateLabel}
      </div>

      {dayEntries ? (
        <div className="sheet__section">
          <DayBar
            entries={barEntries}
            projects={projects}
            date={draft.date}
            nowMinutes={dayEnd}
            workingHours={workingHours}
            upperBoundMin={isToday ? nowMinutes : undefined}
            accentEntryId={entryId ?? "__draft__"}
            warnGaps
            small
            showAxis={false}
          />
          <div className="sheet__nudge">
            <span>
              {mode === "stop" ? "This lands here." : "Where this entry sits in the day."}
              {nudge && ` ${formatMinutes(nudge.gap.endMin - nudge.gap.startMin)} ${nudge.when} the same day is still untracked.`}
            </span>
            {nudge && onFillGap && (
              <Pill size="inline" onClick={() => onFillGap(draft.date, nudge.gap.startMin, nudge.gap.endMin)}>
                Fill it
              </Pill>
            )}
          </div>
        </div>
      ) : (
        /* Saying nothing beats drawing an empty day: outside the loaded window
           this sheet has no entries for the date, and a bar built from that
           would report the whole day as untracked. */
        <p className="sheet__note">
          {draft.date
            ? `${dateLabel} is outside the range loaded, so there is no day view for it here. The entry saves to it all the same.`
            : "Pick a date to see where this sits in the day."}
        </p>
      )}

      <div className="sheet__section field-list">
        <div className="field-row">
          <label className="field-row__label" htmlFor="entry-desc">Description</label>
          <span className="field-row__value">
            <input
              id="entry-desc"
              className="field-row__input"
              placeholder="What did you work on?"
              value={draft.description}
              onChange={(e) => set({ description: e.target.value })}
              maxLength={500}
              autoFocus
              data-autofocus
            />
          </span>
        </div>

        <div className="field-row">
          <label className="field-row__label" htmlFor="entry-project">Project</label>
          <span className="field-row__value">
            <select
              id="entry-project"
              className="field-row__select"
              value={draft.projectId}
              onChange={(e) => set({ projectId: e.target.value, taskId: "" })}
            >
              <option value="">Select project…</option>
              {/* Active projects only — plus this entry's own project if it has
                  since been archived, so editing an old entry can't clear it. */}
              {projects.filter((p) => p.isActive || p.id === draft.projectId).map((p) => (
                <option key={p.id} value={p.id}>{p.name}{p.isActive ? "" : " (archived)"}</option>
              ))}
            </select>
          </span>
        </div>

        <div className="field-row">
          <label className="field-row__label" htmlFor="entry-task">Task</label>
          <span className="field-row__value">
            {addingTask ? (
              <>
                <input
                  className="field-row__input"
                  placeholder="New task name"
                  aria-label="New task name"
                  value={newTaskName}
                  onChange={(e) => setNewTaskName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") { e.preventDefault(); handleCreateTask(); }
                    if (e.key === "Escape") { e.preventDefault(); openTaskField(false); }
                  }}
                  onBlur={(e) => {
                    // Leaving the field is not a commit. Tasks are shared by
                    // everyone on the project, and blur is also what clicking
                    // Cancel or another field does: a name typed and abandoned
                    // was created for the whole organisation (#195). Only
                    // Enter and Add write; moving on to Add is not leaving.
                    if (e.relatedTarget === addTaskButton.current) return;
                    openTaskField(false);
                  }}
                  autoFocus
                />
                <button
                  ref={addTaskButton}
                  type="button"
                  className="field-row__action is-inline"
                  // Keeps focus in the field through the click. Safari doesn't
                  // focus a button on click, so relatedTarget alone can't tell
                  // this from clicking away.
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={handleCreateTask}
                >
                  Add
                </button>
              </>
            ) : (
              <>
                {/* Naming work before doing it produces bad names, so task
                    creation lives here — at the point the work is over and the
                    person knows what it was. */}
                {onAddTask && draft.projectId && (
                  <button type="button" className="field-row__action is-inline" onClick={() => openTaskField(true)}>
                    New task…
                  </button>
                )}
                <select
                  id="entry-task"
                  className="field-row__select"
                  value={draft.taskId}
                  onChange={(e) => set({ taskId: e.target.value })}
                  disabled={!draft.projectId}
                >
                  <option value="">No task</option>
                  {projectTasks.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              </>
            )}
          </span>
        </div>

        {/* Re-dating lives here rather than only on the calendar: mis-dated
            time is a billing error, and dragging a block to another day is not
            a fix anyone finds from the Timesheet (#151). A stop sheet keeps no
            date field for the same reason it keeps no time one — the clock
            just decided both. */}
        {mode !== "stop" && (
          <div className="field-row">
            <label className="field-row__label" htmlFor="entry-date">Date</label>
            <span className="field-row__value">
              <input
                id="entry-date" type="date" className="input"
                value={draft.date} onChange={(e) => set({ date: e.target.value })}
              />
            </span>
          </div>
        )}

        {mode !== "stop" && (
          <div className="field-row">
            <label className="field-row__label" htmlFor="entry-start">Time</label>
            <span className="field-row__value">
              <input
                id="entry-start" type="time" className="input input--time"
                value={draft.startTime} onChange={(e) => set({ startTime: e.target.value })}
              />
              <span className="field-row__sep">to</span>
              <input
                type="time" className="input input--time" aria-label="End time"
                value={draft.endTime} onChange={(e) => set({ endTime: e.target.value })}
              />
            </span>
          </div>
        )}

        <div className="field-row">
          <label className="field-row__label" htmlFor="entry-ratio">Billed to</label>
          <span className="field-row__value">
            <input
              id="entry-ratio"
              className="field-row__input"
              type="number" step="1" min="0"
              style={{ maxWidth: 110 }}
              placeholder="Ratio"
              /* A billing account identifier, never a multiplier — nothing in
                 the app may do arithmetic with it (#71). The field is called
                 the ratio everywhere else the company uses it, including the
                 Dataverse column and the CSV header, so that is what it is
                 called here too. */
              aria-label="Ratio — the billing account this entry's time is billed to"
              value={draft.ratio}
              onChange={(e) => set({ ratio: e.target.value })}
            />
            <span className="field-row__sep" aria-hidden="true">·</span>
            <input
              className="field-row__input"
              style={{ maxWidth: 140 }}
              placeholder="Jira Ticket"
              aria-label="Jira ticket this entry's time is booked against"
              value={draft.jiraTicket}
              onChange={(e) => set({ jiraTicket: e.target.value })}
              maxLength={50}
            />
            {jiraTicketUrl(draft.jiraTicket) && (
              <a
                className="jira-link t-footnote"
                href={jiraTicketUrl(draft.jiraTicket)}
                target="_blank"
                rel="noopener noreferrer"
              >
                Open in Jira
              </a>
            )}
          </span>
        </div>
      </div>

      {activeProject && (
        <p className="sheet__note">
          Not filled in from {activeProject.name}. Enter the ratio and ticket this entry is billed to.
        </p>
      )}

      {overlapNote && <p className="sheet__note sheet__note--warn">{overlapNote}</p>}
      {projectError && <p className="sheet__note">{projectError}</p>}
      {dateError && <p className="form-error" role="alert">{dateError}</p>}
      {timeError && <p className="form-error" role="alert">{timeError}</p>}
      {overnightMode === "ask" && (
        <p className="sheet__note" role="alert">
          This ends before it starts. Did you work past midnight?{" "}
          <button type="button" className="field-row__action is-inline" onClick={() => setOvernightMode("split")}>Split at midnight</button>
          {" · "}
          <button type="button" className="field-row__action is-inline" onClick={() => setOvernightMode("keep")}>Keep as one entry</button>
        </p>
      )}
      {overnightMode === "split" && (
        <p className="sheet__note">
          Saves two entries: {timeLabel(draft.startTime)}–midnight, then midnight–{timeLabel(draft.endTime)} on the next day.
        </p>
      )}

      <div className="sheet__foot">
        {/* No confirmation dialog on delete — it deletes and offers undo.
            Confirming twice for something reversible is the pattern this app
            is done with. */}
        {onDelete && (
          <Pill tone={mode === "stop" ? "quiet" : "danger"} onClick={() => { if (!saving) onDelete(); }} disabled={saving}>
            {mode === "stop" ? "Discard" : "Delete"}
          </Pill>
        )}
        <div className="sheet__foot-right">
          {mode !== "stop" && <Pill tone="quiet" onClick={onClose} disabled={saving}>Cancel</Pill>}
          <Pill tone="primary" onClick={handleSave} disabled={!canSave}>
            {saving ? "Saving…" : "Save"}
          </Pill>
        </div>
      </div>
    </Sheet>
  );
};

/** A draft for a span the user selected on a bar or the calendar grid. */
export function draftForSpan(date: string, startMin: number, endMin: number, projectId = ""): EntryDraft {
  return {
    date,
    startTime: timeInputAt(startMin),
    endTime: timeInputAt(endMin),
    description: "",
    projectId,
    taskId: "",
    jiraTicket: "",
    ratio: "",
  };
}

/** A draft for an entry that already exists. */
export function draftForEntry(entry: TimeEntry): EntryDraft {
  const end = entry.endTime ?? isoAtMinutes(entry.date, minutesOfDay(entry.startTime));
  return {
    date: entry.date,
    startTime: timeInputAt(minutesOfDay(entry.startTime)),
    endTime: timeInputAt(minutesOfDay(end)),
    description: entry.description ?? "",
    projectId: entry.projectId,
    taskId: entry.taskId ?? "",
    jiraTicket: entry.jiraTicket ?? "",
    ratio: entry.ratio !== undefined ? String(entry.ratio) : "",
  };
}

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
export function draftForNow(today: string, workingHours: WorkingHours): EntryDraft {
  const now = minutesOfDay(new Date().toISOString());
  if (now < workingHours.startMin + 60) {
    return draftForSpan(addDaysStr(today, -1), workingHours.endMin - 60, workingHours.endMin);
  }
  const end = Math.min(workingHours.endMin, Math.floor(now / 60) * 60);
  return draftForSpan(today, Math.max(workingHours.startMin, end - 60), end);
}
