import { describe, it, expect } from "vitest";
import type { TimeEntry } from "../types";
import { copyEntriesToDate, previousWorkedDay } from "./copyDay";
import { minutesOfDay } from "./dates";

const entry = (over: Partial<TimeEntry>): TimeEntry => ({
  id: "e", projectId: "p1", taskId: "t1", description: "Standup", ratio: 2, jiraTicket: "PROJ-1",
  date: "2026-09-08", startTime: "2026-09-08T09:00:00", endTime: "2026-09-08T10:30:00", durationMinutes: 90,
  userId: "u", userDisplayName: "U", ...over,
});

describe("previousWorkedDay", () => {
  const byDate = new Map<string, TimeEntry[]>([
    ["2026-09-08", [entry({})]],
    ["2026-09-09", [entry({ date: "2026-09-09", endTime: undefined })]], // running only
  ]);

  it("finds the latest earlier day with a finished entry, skipping a running-only day", () => {
    expect(previousWorkedDay(byDate, "2026-09-11", "2026-09-01")).toBe("2026-09-08");
  });

  it("does not look before the loaded range", () => {
    expect(previousWorkedDay(byDate, "2026-09-11", "2026-09-09")).toBeNull();
  });
});

describe("copyEntriesToDate", () => {
  it("keeps project, task, billing fields and clock times; drops the description", () => {
    const [copy] = copyEntriesToDate([entry({})], "2026-09-10");
    expect(copy).toMatchObject({
      projectId: "p1", taskId: "t1", ratio: 2, jiraTicket: "PROJ-1", date: "2026-09-10", durationMinutes: 90,
    });
    expect(copy).not.toHaveProperty("description");
    expect(minutesOfDay(copy.startTime)).toBe(9 * 60);
    expect(minutesOfDay(copy.endTime!)).toBe(10 * 60 + 30);
  });

  it("orders by start and skips a running entry", () => {
    const copies = copyEntriesToDate([
      entry({ id: "b", startTime: "2026-09-08T13:00:00", endTime: "2026-09-08T14:00:00" }),
      entry({ id: "a" }),
      entry({ id: "r", startTime: "2026-09-08T15:00:00", endTime: undefined }),
    ], "2026-09-10");
    expect(copies.map((c) => minutesOfDay(c.startTime))).toEqual([9 * 60, 13 * 60]);
  });

  it("carries an overnight entry across midnight on the target day", () => {
    const [copy] = copyEntriesToDate([
      entry({ startTime: "2026-09-08T23:00:00", endTime: "2026-09-09T01:00:00", durationMinutes: 120 }),
    ], "2026-09-10");
    expect(copy.durationMinutes).toBe(120);
    expect(new Date(copy.endTime!).getDate()).toBe(11);
  });

  it("reads the duration from instants on a DST day (America/New_York, 2026-03-08)", () => {
    // 01:00 -> 04:00 local spans the spring-forward hour: two real hours.
    const [copy] = copyEntriesToDate([
      entry({ startTime: "2026-03-02T01:00:00", endTime: "2026-03-02T04:00:00", date: "2026-03-02", durationMinutes: 180 }),
    ], "2026-03-08");
    expect(copy.durationMinutes).toBe(120);
  });
});
