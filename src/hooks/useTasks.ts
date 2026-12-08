import { useState, useCallback, useEffect, useMemo, useRef } from "react";
import type { Task } from "../types";
import * as svc from "../services/dataverseService";
import { reportTelemetry } from "../services/telemetry";
import { useToast } from "../contexts/ToastContext";
import { DuplicateTaskError } from "../utils/forms";
import { tempId, isTempId, errMsg } from "./_shared";

export function useTasks() {
  const [tasksByProject, setTasksByProject] = useState<Map<string, Task[]>>(new Map());
  const loadingRef = useRef<Set<string>>(new Set());
  // Bumped when a task mutation starts and again when it settles. A refresh
  // whose snapshot was requested before either can't be trusted: it may
  // predate a create, rename or delete that has since completed locally, and
  // applying it would silently undo that change.
  const mutationsRef = useRef<Map<string, number>>(new Map());
  const touch = useCallback((projectId: string) => {
    mutationsRef.current.set(projectId, (mutationsRef.current.get(projectId) ?? 0) + 1);
  }, []);
  const toast = useToast();

  // Load every task once at bootstrap so task names resolve everywhere —
  // timesheet badges, calendar blocks, Reports "Top Tasks", search and the
  // CSV export — without the user first visiting a page that happens to
  // lazily fetch that project's tasks.
  useEffect(() => {
    svc.getAllTasks().then(({ items: all, truncated }) => {
      // Missing task rows read as blank task names everywhere — the same
      // failure the catch below reports, arrived at by a different route.
      if (truncated) toast(truncated.message, "error");
      const grouped = new Map<string, Task[]>();
      for (const t of all) {
        if (!grouped.has(t.projectId)) grouped.set(t.projectId, []);
        grouped.get(t.projectId)!.push(t);
      }
      setTasksByProject((prev) => {
        // A project already in the map holds fresher data (a lazy load or an
        // optimistic add that raced this fetch) — keep it.
        const next = new Map(grouped);
        prev.forEach((list, pid) => next.set(pid, list));
        return next;
      });
    }).catch((err) => {
      // Non-fatal for the pickers — the per-project lazy loads below still
      // cover those. But it is NOT invisible: until the lazy loads happen to
      // fire, task names render blank across the timesheet, calendar, reports
      // and the CSV export, and this used to be swallowed to console.error with
      // no signal to the user and none to us (#111).
      reportTelemetry({
        name: "bulk_task_load_failed",
        severity: "error",
        message: "getAllTasks() failed at bootstrap; task names will be missing until lazily loaded",
        props: { error: errMsg(err) },
      });
      toast("Some task names may be missing — reload if they don't appear.", "error");
    });
  }, [toast]);

  // Re-reads every time it is called, which the callers do when a project is
  // picked or a sheet opens. A guard on "already loaded" meant a teammate's new
  // task stayed invisible until reload, and the natural answer to not seeing
  // "Code review" was to create a second one (#197). The callback is stable
  // (no dependency on the map) because the entry sheet calls it from an effect
  // keyed on its identity — an unstable one would refetch in a loop.
  const loadTasksForProject = useCallback(async (projectId: string) => {
    if (!projectId || isTempId(projectId) || loadingRef.current.has(projectId)) return;
    loadingRef.current.add(projectId);
    try {
      // One retry if a mutation lands mid-read; after that the local state,
      // which already holds the mutation, is better than a stale snapshot.
      for (let attempt = 0; attempt < 2; attempt++) {
        const version = mutationsRef.current.get(projectId) ?? 0;
        const { items: loaded, truncated } = await svc.getTasksForProject(projectId);
        if ((mutationsRef.current.get(projectId) ?? 0) !== version) continue;
        if (truncated) toast(truncated.message, "error");
        setTasksByProject((prev) => {
          // A task still carrying a temp id is mid-create and not in the
          // server's answer yet. Unless the server already has that name: a
          // create whose response lost its id (#70) keeps its temp row after
          // a failed reconcile, and keeping it beside the real one would show
          // the task twice for good.
          const have = new Set(loaded.map((t) => t.name.trim().toLowerCase()));
          const pending = (prev.get(projectId) ?? []).filter(
            (t) => isTempId(t.id) && !have.has(t.name.trim().toLowerCase()),
          );
          return new Map([...prev, [projectId, [...loaded, ...pending]]]);
        });
        return;
      }
    } catch (err) {
      toast(`Could not load tasks: ${errMsg(err)}`, "error");
    } finally {
      loadingRef.current.delete(projectId);
    }
  }, [toast]);

  const tasks = useMemo(() => [...tasksByProject.values()].flat(), [tasksByProject]);

  const addTask = useCallback(async (data: Omit<Task, "id">) => {
    if (isTempId(data.projectId)) {
      toast("Project is still saving — please wait a moment and try again", "error");
      throw new Error("Project not yet saved");
    }
    const optimistic: Task = { ...data, id: tempId() };
    touch(data.projectId);
    setTasksByProject((prev) => {
      const existing = prev.get(data.projectId) ?? [];
      return new Map([...prev, [data.projectId, [...existing, optimistic]]]);
    });
    try {
      // The local list the callers checked can be partial — a read still in
      // flight, truncated, or failed — so ask the server before filing a second
      // record under a name it already holds (#221). A failed lookup falls
      // through to the create: blocking every new task on a lookup outage is
      // worse than the duplicate it narrows, which can be removed by hand.
      const found = await svc.findActiveTaskByName(data.projectId, data.name).catch(() => null);
      if (found) {
        // The optimistic row gives way to the record that was already there.
        setTasksByProject((prev) => {
          const rest = (prev.get(data.projectId) ?? []).filter((t) => t.id !== optimistic.id && t.id !== found.id);
          return new Map([...prev, [data.projectId, [...rest, found]]]);
        });
        throw new DuplicateTaskError(found);
      }
      const real = await svc.createTask(data);
      // No server id means the connector dropped the response body. Keeping
      // the temp id leaves the task pickable and covered by the temp-id guards
      // above, instead of an `id: ""` row that rename/delete would send to the
      // wrong endpoint; the re-read below reconciles it to the real record.
      const resolved = real.id ? real : { ...real, id: optimistic.id };
      setTasksByProject((prev) => {
        const existing = (prev.get(data.projectId) ?? []).map((t) => (t.id === optimistic.id ? resolved : t));
        return new Map([...prev, [data.projectId, existing]]);
      });
      if (!real.id) {
        svc.getTasksForProject(data.projectId)
          .then(({ items: loaded }) => setTasksByProject((prev) => new Map([...prev, [data.projectId, loaded]])))
          .catch(() => { /* the temp-id row stays until the next load */ });
      }
      return resolved;
    } catch (err) {
      // Not a failure: the callers pick the existing task, and nothing here
      // should read as an error.
      if (err instanceof DuplicateTaskError) throw err;
      setTasksByProject((prev) => {
        const existing = (prev.get(data.projectId) ?? []).filter((t) => t.id !== optimistic.id);
        return new Map([...prev, [data.projectId, existing]]);
      });
      toast(`Could not create task: ${errMsg(err)}`, "error");
      throw err;
    } finally {
      touch(data.projectId);
    }
  }, [toast, touch]);

  const setTaskActive = useCallback((projectId: string, taskId: string, isActive: boolean) => {
    setTasksByProject((prev) => {
      const existing = (prev.get(projectId) ?? []).map((t) => (t.id === taskId ? { ...t, isActive } : t));
      return new Map([...prev, [projectId, existing]]);
    });
  }, []);

  // "Deleting" a task deactivates it (see dataverseService) so historical
  // entries keep their task names. The task stays in the map flagged inactive
  // — pickers filter it out — and undo restores the very same record.
  const deleteTask = useCallback(async (task: Task) => {
    if (isTempId(task.id)) {
      // A temp id no longer means "never saved": since #70 it also covers a
      // task that *was* created but whose id came back missing. Dropping it
      // locally would hide a row that still exists and reappears on the next
      // load, so refuse the same way the other pending-record guards do.
      toast("Task is still saving — please wait a moment and try again", "error");
      throw new Error("Task not yet saved");
    }
    touch(task.projectId);
    setTaskActive(task.projectId, task.id, false);
    try {
      await svc.deactivateTask(task.id);
    } catch (err) {
      setTaskActive(task.projectId, task.id, true);
      toast(`Could not delete task: ${errMsg(err)}`, "error");
      throw err;
    } finally {
      touch(task.projectId);
    }
  }, [setTaskActive, toast, touch]);

  const renameTask = useCallback(async (task: Task, newName: string) => {
    const name = newName.trim();
    if (!name || name === task.name) return;
    if (isTempId(task.id)) {
      toast("Task is still saving — please wait a moment and try again", "error");
      throw new Error("Task not yet saved");
    }
    const patch = (taskName: string) => setTasksByProject((prev) => {
      const existing = (prev.get(task.projectId) ?? []).map((t) => (t.id === task.id ? { ...t, name: taskName } : t));
      return new Map([...prev, [task.projectId, existing]]);
    });
    touch(task.projectId);
    patch(name);
    try {
      // Keep the optimistic name on success rather than adopting the response
      // wholesale — a dropped response body would otherwise blank other fields.
      await svc.updateTask(task.id, { name });
    } catch (err) {
      patch(task.name);
      toast(`Could not rename task: ${errMsg(err)}`, "error");
      throw err;
    } finally {
      touch(task.projectId);
    }
  }, [toast, touch]);

  const restoreTask = useCallback(async (task: Task) => {
    touch(task.projectId);
    setTaskActive(task.projectId, task.id, true);
    try {
      await svc.reactivateTask(task.id);
    } catch (err) {
      setTaskActive(task.projectId, task.id, false);
      toast(`Could not restore task: ${errMsg(err)}`, "error");
      throw err;
    } finally {
      touch(task.projectId);
    }
  }, [setTaskActive, toast, touch]);

  return { tasks, addTask, deleteTask, restoreTask, renameTask, loadTasksForProject };
}
