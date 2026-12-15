/**
 * Per-person totals behind the Team page's period report.
 *
 * Pure for the same reason reportAggregations is: these are numbers a manager
 * signs off on, and a person silently dropped from a quarter, or a running
 * timer counted as zero-length time, looks entirely plausible on screen.
 */
import type { TeamContext, TeamEntry } from "../services/teamService";
import { getDaysInRange } from "./reportAggregations";

export interface MemberTotal {
  id: string;
  name: string;
  isSelf: boolean;
  isDirect: boolean;
  totalMinutes: number;
  /** Distinct dates in the range carrying logged time, weekends included. */
  daysLogged: number;
  /** Weekdays in the range up to and including today that carry no time. */
  missingWeekdays: number;
  /** Weekdays in the range up to and including today — the denominator. */
  elapsedWeekdays: number;
}

/** Entries that count toward a total: closed, and carrying time. A running
 *  timer has no duration yet, and counting it as zero would still count its
 *  day as logged. */
export function countableEntries<T extends TeamEntry>(entries: T[], from: string, to: string): T[] {
  return entries.filter((e) => e.endTime && e.durationMinutes && e.date >= from && e.date <= to);
}

/** Monday–Friday dates in the range that have already started. */
export function elapsedWeekdays(from: string, to: string, today: string): string[] {
  const last = to < today ? to : today;
  if (last < from) return [];
  return getDaysInRange(from, last).filter((d) => {
    const day = new Date(`${d}T00:00:00`).getDay();
    return day !== 0 && day !== 6;
  });
}

/**
 * One row per person, biggest total first.
 *
 * Direct reports get a row whether or not they logged anything — a quarter
 * with nothing in it is exactly what the manager needs to see — and so does
 * anyone else whose rows the server returned (the manager themself, and
 * indirect reports at hierarchy depth > 1). `entries` is expected to be
 * countable already; see countableEntries.
 *
 * `includeEmptyReports` is off when the page is narrowed to one project: a
 * report who logged nothing on that project isn't missing from it, they work
 * on something else, and listing them at zero reads as an accusation.
 */
export function buildMemberTotals(
  entries: TeamEntry[],
  ctx: TeamContext,
  from: string,
  to: string,
  today: string,
  includeEmptyReports = true,
): MemberTotal[] {
  const directIds = new Set(ctx.reports.map((m) => m.id));
  const byOwner = new Map<string, { name: string; entries: TeamEntry[] }>();
  if (includeEmptyReports) ctx.reports.forEach((m) => byOwner.set(m.id, { name: m.name, entries: [] }));
  entries.forEach((e) => {
    if (!e.ownerId) return;
    const bucket = byOwner.get(e.ownerId);
    if (bucket) bucket.entries.push(e);
    else {
      // A direct report's name comes from the manager probe, which is the
      // reliable one; everyone else's from the row's owner annotation.
      const name = ctx.reports.find((m) => m.id === e.ownerId)?.name ?? (e.ownerName || "Unknown user");
      byOwner.set(e.ownerId, { name, entries: [e] });
    }
  });

  const weekdays = elapsedWeekdays(from, to, today);
  const out: MemberTotal[] = [];
  byOwner.forEach(({ name, entries: own }, id) => {
    const dates = new Set(own.map((e) => e.date));
    out.push({
      id,
      name,
      isSelf: id === ctx.myUserId,
      isDirect: directIds.has(id),
      totalMinutes: own.reduce((sum, e) => sum + (e.durationMinutes || 0), 0),
      daysLogged: dates.size,
      missingWeekdays: weekdays.filter((d) => !dates.has(d)).length,
      elapsedWeekdays: weekdays.length,
    });
  });
  // Ties broken by name so the order doesn't shuffle between renders.
  return out.sort((a, b) => b.totalMinutes - a.totalMinutes || a.name.localeCompare(b.name));
}
