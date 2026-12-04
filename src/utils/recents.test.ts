import { describe, it, expect } from "vitest";
import { recentPairs } from "./recents";
import type { Project, Task, TimeEntry } from "../types";

const project = (id: string, isActive = true) => ({ id, name: `P${id}`, isActive }) as Project;
const task = (id: string, projectId: string, isActive = true) => ({ id, projectId, name: `T${id}`, isActive }) as Task;
const entry = (id: string, projectId: string, taskId: string | undefined, startTime: string) =>
  ({ id, projectId, taskId, startTime }) as TimeEntry;

describe("recentPairs", () => {
  const projects = [project("1"), project("2"), project("3", false)];
  const tasks = [task("a", "1"), task("b", "2"), task("c", "3"), task("d", "1", false)];

  it("lists distinct pairs, newest first", () => {
    const out = recentPairs([
      entry("e1", "1", "a", "2026-12-01T09:00:00-05:00"),
      entry("e2", "2", "b", "2026-12-03T09:00:00-05:00"),
      entry("e3", "1", "a", "2026-12-04T09:00:00-05:00"),
    ], projects, tasks);
    expect(out.map((p) => p.label)).toEqual(["P1 · Ta", "P2 · Tb"]);
  });

  it("skips entries with no task, archived projects and inactive tasks", () => {
    const out = recentPairs([
      entry("e1", "1", undefined, "2026-12-04T09:00:00-05:00"),
      entry("e2", "3", "c", "2026-12-03T09:00:00-05:00"),
      entry("e3", "1", "d", "2026-12-02T09:00:00-05:00"),
      entry("e4", "2", "b", "2026-12-01T09:00:00-05:00"),
    ], projects, tasks);
    expect(out.map((p) => p.taskId)).toEqual(["b"]);
  });

  it("caps the list", () => {
    const many = Array.from({ length: 6 }, (_, i) => entry(`e${i}`, "1", "a", `2026-12-0${i + 1}T09:00:00-05:00`));
    expect(recentPairs(many, projects, tasks, 4)).toHaveLength(1);
    const ts = Array.from({ length: 6 }, (_, i) => task(`t${i}`, "1"));
    const es = ts.map((t, i) => entry(`x${i}`, "1", t.id, `2026-12-0${i + 1}T09:00:00-05:00`));
    expect(recentPairs(es, projects, ts, 4).map((p) => p.taskId)).toEqual(["t5", "t4", "t3", "t2"]);
  });
});
