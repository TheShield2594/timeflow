import { describe, it, expect } from "vitest";
import { buildMemberTotals, countableEntries, elapsedWeekdays } from "./teamAggregations";
import type { TeamContext, TeamEntry } from "../services/teamService";

const CTX: TeamContext = {
  myUserId: "me",
  reports: [{ id: "a", name: "Avery" }, { id: "b", name: "Jordan" }],
};

function entry(ownerId: string, date: string, minutes: number, extra: Partial<TeamEntry> = {}): TeamEntry {
  return {
    id: `${ownerId}-${date}-${minutes}`,
    projectId: "p1",
    startTime: `${date}T13:00:00Z`,
    endTime: `${date}T14:00:00Z`,
    durationMinutes: minutes,
    date,
    userId: ownerId,
    userDisplayName: ownerId,
    ownerId,
    ownerName: `${ownerId} (annotation)`,
    ...extra,
  };
}

describe("countableEntries", () => {
  it("drops running timers, zero-length rows and anything outside the range", () => {
    const kept = entry("a", "2026-07-06", 60);
    const rows = [
      kept,
      entry("a", "2026-07-07", 0),
      entry("a", "2026-07-08", 30, { endTime: undefined }),
      entry("a", "2026-06-30", 60),
    ];
    expect(countableEntries(rows, "2026-07-01", "2026-07-31")).toEqual([kept]);
  });
});

describe("elapsedWeekdays", () => {
  it("counts Monday to Friday, stopping at today", () => {
    // Wed 1 Jul – Fri 10 Jul 2026, today Tue 7 Jul: 1, 2, 3, 6, 7.
    expect(elapsedWeekdays("2026-07-01", "2026-07-10", "2026-07-07"))
      .toEqual(["2026-07-01", "2026-07-02", "2026-07-03", "2026-07-06", "2026-07-07"]);
  });

  it("is empty for a period that hasn't started", () => {
    expect(elapsedWeekdays("2026-08-01", "2026-08-31", "2026-07-07")).toEqual([]);
  });
});

describe("buildMemberTotals", () => {
  const TODAY = "2026-07-10"; // Friday: 1–10 Jul holds eight weekdays.

  it("keeps a direct report who logged nothing, at zero, with every weekday missing", () => {
    const rows = buildMemberTotals([entry("a", "2026-07-06", 120)], CTX, "2026-07-01", "2026-07-31", TODAY);
    const jordan = rows.find((r) => r.id === "b")!;
    expect(jordan).toMatchObject({ totalMinutes: 0, daysLogged: 0, missingWeekdays: 8, elapsedWeekdays: 8 });
  });

  it("sums a person's time and counts the days it fell on, weekends logged but not owed", () => {
    const rows = buildMemberTotals(
      [entry("a", "2026-07-06", 120), entry("a", "2026-07-06", 30), entry("a", "2026-07-04", 60)],
      CTX, "2026-07-01", "2026-07-31", TODAY,
    );
    // Saturday the 4th is a logged day, but not a weekday the gap is measured over.
    expect(rows[0]).toMatchObject({ id: "a", totalMinutes: 210, daysLogged: 2, missingWeekdays: 7 });
  });

  it("adds the manager and indirect reports from their rows, and names direct reports from the probe", () => {
    const rows = buildMemberTotals(
      [entry("me", "2026-07-06", 60), entry("indirect", "2026-07-06", 30), entry("a", "2026-07-06", 90)],
      CTX, "2026-07-01", "2026-07-31", TODAY,
    );
    expect(rows.map((r) => [r.name, r.isSelf, r.isDirect])).toEqual([
      ["Avery", false, true],
      ["me (annotation)", true, false],
      ["indirect (annotation)", false, false],
      ["Jordan", false, true],
    ]);
  });

  it("leaves out reports with nothing on the narrowed set when asked to", () => {
    const rows = buildMemberTotals([entry("a", "2026-07-06", 60)], CTX, "2026-07-01", "2026-07-31", TODAY, false);
    expect(rows.map((r) => r.id)).toEqual(["a"]);
    expect(rows[0].name).toBe("Avery");
  });

  it("orders by total, then by name so ties hold still", () => {
    const rows = buildMemberTotals(
      [entry("b", "2026-07-06", 60), entry("a", "2026-07-06", 60)],
      CTX, "2026-07-01", "2026-07-31", TODAY,
    );
    expect(rows.map((r) => r.name)).toEqual(["Avery", "Jordan"]);
  });
});
