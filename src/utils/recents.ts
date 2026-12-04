import type { Project, Task, TimeEntry } from "../types";

export interface RecentPair {
  projectId: string;
  taskId: string;
  label: string;
}

/**
 * The last few distinct project · task pairs, newest first, for the top of the
 * timer's picker.
 *
 * Only pairs whose task already exists and is still active qualify, which is
 * what keeps this compatible with "name tasks after the work": nothing here
 * creates or names a task, it re-offers one that was named after the fact. A
 * pair whose project is archived, or whose task isn't in the loaded set, is
 * skipped rather than shown by id.
 */
export function recentPairs(
  entries: TimeEntry[],
  projects: Project[],
  tasks: Task[],
  limit = 4,
): RecentPair[] {
  const projectById = new Map(projects.map((p) => [p.id, p]));
  const taskById = new Map(tasks.map((t) => [t.id, t]));
  // ISO instants with a consistent offset sort lexically, but entries from
  // different DST offsets don't — compare as instants.
  const newestFirst = [...entries].sort((a, b) => Date.parse(b.startTime) - Date.parse(a.startTime));
  const seen = new Set<string>();
  const out: RecentPair[] = [];
  for (const e of newestFirst) {
    if (!e.taskId) continue;
    const key = `${e.projectId}|${e.taskId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const project = projectById.get(e.projectId);
    const task = taskById.get(e.taskId);
    if (!project?.isActive || !task?.isActive) continue;
    out.push({ projectId: project.id, taskId: task.id, label: `${project.name} · ${task.name}` });
    if (out.length === limit) break;
  }
  return out;
}
