import type { NewTimeEntry, TimeEntry } from "../types";
import { addDaysStr, dateAtMinutes, localDateStr, minutesBetween, minutesOfDay } from "./dates";

/**
 * The latest day before `date`, no earlier than `from`, that has a finished
 * entry on it: the day "Same as…" offers to copy. Running timers don't count —
 * they have no end to copy — and the search stops at `from` because the days
 * before it aren't loaded, so a day found there would be a guess.
 */
export function previousWorkedDay(
  byDate: ReadonlyMap<string, readonly TimeEntry[]>,
  date: string,
  from: string,
): string | null {
  for (let d = addDaysStr(date, -1); d >= from; d = addDaysStr(d, -1)) {
    if (byDate.get(d)?.some((e) => e.endTime)) return d;
  }
  return null;
}

// Whole calendar days between two YYYY-MM-DD keys. UTC arithmetic on the parts
// is exact here because only the day count is wanted, not an instant.
function calendarDaysBetween(a: string, b: string): number {
  const utc = (s: string) => {
    const [y, m, d] = s.split("-").map(Number);
    return Date.UTC(y, m - 1, d);
  };
  return Math.round((utc(b) - utc(a)) / 86_400_000);
}

/**
 * `sources` laid onto `target`: same project, task, billing fields and wall-
 * clock times. Descriptions are left behind — they describe what happened on
 * the day they were written, and a copied one would assert more than the user
 * chose to. Entries still running are skipped.
 *
 * Times are rebuilt from the local clock on the target day rather than by
 * adding 24h of milliseconds, and the duration is read back from the new
 * instants, so a copy onto a DST day is as long as the clock says (#87).
 */
export function copyEntriesToDate(sources: readonly TimeEntry[], target: string): NewTimeEntry[] {
  return sources
    .filter((e) => e.endTime)
    .sort((a, b) => a.startTime.localeCompare(b.startTime))
    .map((e) => {
      const endDayOffset = calendarDaysBetween(e.date, localDateStr(new Date(e.endTime!)));
      const start = dateAtMinutes(target, minutesOfDay(e.startTime));
      const end = dateAtMinutes(target, minutesOfDay(e.endTime!) + endDayOffset * 1440);
      return {
        projectId: e.projectId,
        taskId: e.taskId,
        startTime: start.toISOString(),
        endTime: end.toISOString(),
        durationMinutes: minutesBetween(start, end),
        ratio: e.ratio,
        jiraTicket: e.jiraTicket,
        date: target,
      };
    });
}
