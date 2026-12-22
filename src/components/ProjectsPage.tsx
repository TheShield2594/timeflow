import React, { useMemo, useRef, useState } from "react";
import type { Task } from "../types";
import { formatMinutes, parseRatioInput } from "../hooks";
import { useData } from "../contexts/DataContext";
import { DEFAULT_PROJECT_COLOR } from "../utils/colors";
import { findDuplicateTask, DuplicateTaskError } from "../utils/forms";
import { useToast } from "../contexts/ToastContext";
import { ListCard } from "./ListCard";
import { SegmentedControl } from "./SegmentedControl";
import { Dropdown } from "./Dropdown";
import { FloatingActionBar } from "./FloatingActionBar";
import { SearchStatus } from "./SearchStatus";
import { Sheet } from "./Sheet";
import { Pill } from "./Pill";
import { jiraTicketUrl } from "../utils/jira";
import { DATE_LOCALE } from "../utils/dates";

/**
 * The colours a project can be painted in — the Everence palette, and nothing
 * else. A project's colour is the only thing that identifies it on a bar, a
 * dot or a calendar block, so the picker excludes hues already taken: two
 * projects sharing one makes every one of those marks ambiguous.
 */
const PALETTE: { hex: string; name: string }[] = [
  { hex: "#719500", name: "Green" },
  { hex: "#358450", name: "Grass" },
  { hex: "#225433", name: "Forest" },
  { hex: "#B5BF00", name: "Lime" },
  { hex: "#0080BD", name: "Blue" },
  { hex: "#4DC5E2", name: "Robin" },
  { hex: "#00739F", name: "Royal" },
  { hex: "#003346", name: "Navy" },
  { hex: "#CC4F00", name: "Pumpkin" },
  { hex: "#F3AE00", name: "Lemon" },
  { hex: "#4B5457", name: "Charcoal" },
];

const PAGE_SIZE = 5;
/**
 * Tasks listed before the rest fold behind "Show N more". A fold, not a cap:
 * this page is the only place a task is managed, so one that can't be reached
 * here can't be deleted anywhere (#190).
 */
const TASKS_SHOWN = 5;

type Scope = "active" | "archived";
type Sort = "hours" | "name" | "tasks";

const SORT_LABEL: Record<Sort, string> = { hours: "Hours", name: "Name", tasks: "Tasks" };

interface FormDraft {
  editingId: string | null;
  name: string;
  description: string;
  color: string;
  ratio: string;
  jiraTicket: string;
}

function emptyDraft(taken: Set<string>): FormDraft {
  const free = PALETTE.find((c) => !taken.has(c.hex.toLowerCase()))?.hex ?? DEFAULT_PROJECT_COLOR;
  return { editingId: null, name: "", description: "", color: free, ratio: "", jiraTicket: "" };
}

/**
 * One list, with the open project's tasks drawn underneath its own row.
 *
 * The old page was a grid of cards, each with a header, a task strip, a
 * sparkline and a footer — a card inside a card inside a panel, repeated
 * twelve times. A project is a row with a number on it; its tasks belong
 * under it, not in a box of their own.
 */
/** "Sep 6" — the window the totals cover, named by its dates rather than by
 *  how the app happened to fetch it. */
const shortDay = (d: string) =>
  new Date(`${d}T00:00:00`).toLocaleDateString(DATE_LOCALE, { month: "short", day: "numeric" });

export const ProjectsPage: React.FC = () => {
  const {
    projects, tasks, entries, loadedRange,
    addProject, editProject, archiveProject, restoreProject,
    addTask, deleteTask, restoreTask, loadTasksForProject,
  } = useData();

  const [scope, setScope] = useState<Scope>("active");
  const [sort, setSort] = useState<Sort>("hours");
  const [search, setSearch] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  /** The expanded project whose whole task list is unfolded. */
  const [allTasksFor, setAllTasksFor] = useState<string | null>(null);
  /** The expanded project whose archived tasks are listed. */
  const [archivedFor, setArchivedFor] = useState<string | null>(null);
  const [visible, setVisible] = useState(PAGE_SIZE);
  const toast = useToast();
  const [draft, setDraft] = useState<FormDraft | null>(null);
  // What the sheet opened with, so "has anything been typed" is a comparison
  // rather than a flag every field has to remember to set.
  const pristine = useRef<string | null>(null);
  const openDraft = (next: FormDraft) => {
    pristine.current = JSON.stringify(next);
    setDraft(next);
  };
  const closeDraft = () => { pristine.current = null; setDraft(null); };
  const isDirty = draft !== null && JSON.stringify(draft) !== pristine.current;
  // A ref beside the state: a double-click lands twice before the re-render
  // that disables Save, and the second call must already see the first (#194).
  const savingRef = useRef(false);
  const [saving, setSaving] = useState(false);
  const [newTaskFor, setNewTaskFor] = useState<string | null>(null);
  const [newTaskName, setNewTaskName] = useState("");
  /**
   * Which project owns the task field, mirrored in a ref.
   *
   * State drives the render; this answers "is the field still unclaimed?"
   * synchronously, from inside a promise that may settle long after the user
   * moved on. The two have to move together — a guard that restored the name
   * without the project would put one project's name in another's field — so
   * every open and close goes through `openTaskField`.
   */
  const taskFieldOwner = useRef<string | null>(null);
  const openTaskField = (projectId: string | null, name = "") => {
    taskFieldOwner.current = projectId;
    setNewTaskFor(projectId);
    setNewTaskName(name);
  };

  const takenColors = useMemo(
    () => new Set(projects.filter((p) => p.isActive).map((p) => (p.color || "").toLowerCase())),
    [projects]
  );

  const minutesByProject = useMemo(() => {
    const map = new Map<string, number>();
    for (const entry of entries) {
      map.set(entry.projectId, (map.get(entry.projectId) ?? 0) + (entry.durationMinutes || 0));
    }
    return map;
  }, [entries]);

  const minutesByTask = useMemo(() => {
    const map = new Map<string, number>();
    for (const entry of entries) {
      if (entry.taskId) map.set(entry.taskId, (map.get(entry.taskId) ?? 0) + (entry.durationMinutes || 0));
    }
    return map;
  }, [entries]);

  const tasksByProject = useMemo(() => {
    const map = new Map<string, Task[]>();
    for (const task of tasks) {
      if (!task.isActive) continue;
      if (!map.has(task.projectId)) map.set(task.projectId, []);
      map.get(task.projectId)!.push(task);
    }
    return map;
  }, [tasks]);

  // Archived tasks stay out of every count and picker; they are listed only
  // when asked for, so one archived by mistake can be brought back.
  const archivedTasksByProject = useMemo(() => {
    const map = new Map<string, Task[]>();
    for (const task of tasks) {
      if (task.isActive) continue;
      if (!map.has(task.projectId)) map.set(task.projectId, []);
      map.get(task.projectId)!.push(task);
    }
    return map;
  }, [tasks]);

  const activeCount = projects.filter((p) => p.isActive).length;
  const archivedCount = projects.length - activeCount;

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return projects
      .filter((p) => (scope === "active" ? p.isActive : !p.isActive))
      .filter((p) => {
        if (!q) return true;
        if (p.name.toLowerCase().includes(q)) return true;
        return (tasksByProject.get(p.id) ?? []).some((t) => t.name.toLowerCase().includes(q));
      })
      .map((p) => ({
        project: p,
        minutes: minutesByProject.get(p.id) ?? 0,
        taskCount: (tasksByProject.get(p.id) ?? []).length,
      }))
      .sort((a, b) => {
        if (sort === "name") return a.project.name.localeCompare(b.project.name);
        if (sort === "tasks") return b.taskCount - a.taskCount;
        return b.minutes - a.minutes;
      });
  }, [projects, scope, search, sort, minutesByProject, tasksByProject]);

  const peak = Math.max(...rows.map((r) => r.minutes), 1);
  const shown = rows.slice(0, visible);
  const hidden = rows.length - shown.length;
  const totalTasks = tasks.filter((t) => t.isActive).length;

  const toggle = (projectId: string) => {
    // Every open or close starts folded — including reopening the project
    // that was unfolded, after visiting another one.
    setAllTasksFor(null);
    setArchivedFor(null);
    setExpandedId((current) => {
      if (current === projectId) return null;
      loadTasksForProject(projectId);
      return projectId;
    });
  };

  const saveDraft = async () => {
    if (!draft || !draft.name.trim() || savingRef.current) return;
    // Editing must not resurrect an archived project. The Edit button is on
    // every expanded row, archived ones included, so a payload that hardcoded
    // `isActive: true` turned "fix a typo in the name" into "un-archive it" —
    // and the row then vanished out of the list the user was looking at.
    // Archiving and restoring are their own explicit actions.
    const existing = draft.editingId ? projects.find((p) => p.id === draft.editingId) : undefined;
    const payload = {
      name: draft.name.trim(),
      description: draft.description.trim() || undefined,
      color: draft.color,
      ratio: parseRatioInput(draft.ratio),
      jiraTicket: draft.jiraTicket.trim() || undefined,
      isActive: existing ? existing.isActive : true,
    };
    savingRef.current = true;
    setSaving(true);
    try {
      if (draft.editingId) await editProject(draft.editingId, payload);
      else await addProject(payload);
      closeDraft();
    } catch {
      // The data hooks already toast the failure; keep the sheet open to retry.
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const createTask = async (projectId: string) => {
    const name = newTaskName.trim();
    if (!name) { openTaskField(null); return; }
    // Cleared *before* the await, not after. The field commits on Enter and
    // again on blur, and pressing Enter then clicking away sent the same name
    // twice while the first request was still in flight — two task records for
    // one typed name.
    openTaskField(null);
    if (findDuplicateTask(tasks.filter((t) => t.projectId === projectId), name)) {
      toast(`This project already has a task named "${name}".`, "error");
      return;
    }
    try {
      await addTask({ projectId, name, isActive: true });
    } catch (err) {
      if (err instanceof DuplicateTaskError) {
        toast(`This project already has a task named "${name}".`, "error");
        return;
      }
      // Toasted upstream — and the field comes back with what was typed in it.
      // The duplicate came from the double-submit path, which the clear above
      // still closes; a write that *failed* left nothing to duplicate, so
      // there is no trade to make here (#153).
      //
      // Only while nothing else has claimed the field, though. This can settle
      // long after the user gave up and started typing a different task, and
      // the name in front of them outranks the one that didn't save.
      if (taskFieldOwner.current === null) openTaskField(projectId, name);
    }
  };

  return (
    <>
      <div className="page__head">
        <h1 className="page__title t-large-title">Projects</h1>
        <span className="t-subhead t-secondary">{activeCount} active · {totalTasks} tasks</span>
      </div>

      <div className="page__toolbar">
        <SegmentedControl
          ariaLabel="Project scope"
          value={scope}
          onChange={(next) => { setScope(next); setVisible(PAGE_SIZE); setExpandedId(null); }}
          options={[
            { value: "active", label: `Active ${activeCount}` },
            { value: "archived", label: `Archived ${archivedCount}` },
          ]}
        />
        <div className="page__toolbar-right">
          <input
            className="search"
            placeholder="Search projects and tasks"
            aria-label="Search projects and tasks"
            value={search}
            onChange={(e) => { setSearch(e.target.value); setVisible(PAGE_SIZE); }}
          />
          <SearchStatus query={search} count={rows.length} noun={["project", "projects"]} />
          <span className="t-subhead t-secondary projects__sort">
            Sort ·{" "}
            <Dropdown
              value={sort}
              onChange={setSort}
              ariaLabel="Sort projects"
              align="end"
              options={(Object.keys(SORT_LABEL) as Sort[]).map((key) => ({
                value: key,
                label: SORT_LABEL[key],
              }))}
            />
          </span>
        </div>
      </div>

      {rows.length === 0 ? (
        <div className="empty">
          <div className="empty__title t-title2">
            {scope === "archived" ? "Nothing archived" : search ? "No project matches that" : "Time is tracked against a project"}
          </div>
          <p className="empty__body t-body">
            {scope === "archived"
              ? "Archiving a project keeps its history in reports and exports while taking it out of the way."
              : search
                ? "Try a shorter search, or check the archived list."
                : "Make one for the work you do most. You can rename it later, and archiving keeps its history."}
          </p>
          {scope === "active" && !search && (
            <button type="button" className="empty__action" onClick={() => openDraft(emptyDraft(takenColors))}>
              Create a project
            </button>
          )}
        </div>
      ) : (
        <>
          <div className="t-group-label t-secondary" style={{ margin: "8px 0 10px" }}>
            {loadedRange ? `Hours, ${shortDay(loadedRange.from)} – ${shortDay(loadedRange.to)}` : "Hours"}
          </div>
          <ListCard>
            {shown.map(({ project, minutes, taskCount }) => {
              const expanded = expandedId === project.id;
              const projectTasks = (tasksByProject.get(project.id) ?? [])
                .slice()
                .sort((a, b) => (minutesByTask.get(b.id) ?? 0) - (minutesByTask.get(a.id) ?? 0));
              const archivedTasks = archivedTasksByProject.get(project.id) ?? [];
              return (
                <React.Fragment key={project.id}>
                  <button
                    type="button"
                    className="projects__row"
                    onClick={() => toggle(project.id)}
                    aria-expanded={expanded}
                  >
                    <span className="dot dot--lg" style={{ "--pc": project.color || DEFAULT_PROJECT_COLOR } as React.CSSProperties} />
                    <span style={{ minWidth: 0 }}>
                      <span className="projects__name">
                        {project.name}
                        <span className="projects__chev" aria-hidden="true">{expanded ? "▾" : "▸"}</span>
                      </span>
                      <span className="projects__sub">
                        {taskCount} {taskCount === 1 ? "task" : "tasks"} ·{" "}
                        {project.ratio !== undefined ? `Ratio ${project.ratio}` : "no billing account"}
                      </span>
                    </span>
                    <span className="projects__bar">
                      <span
                        className="projects__bar-fill"
                        style={{
                          width: `${(minutes / peak) * 100}%`,
                          "--pc": project.color || DEFAULT_PROJECT_COLOR,
                        } as React.CSSProperties}
                      />
                    </span>
                    <span className="projects__hours">{formatMinutes(minutes)}</span>
                  </button>

                  {expanded && (
                    <div className="projects__tasks">
                      {(allTasksFor === project.id ? projectTasks : projectTasks.slice(0, TASKS_SHOWN)).map((task) => (
                        <div key={task.id} className="projects__task">
                          <span className="projects__task-name">{task.name}</span>
                          <span className="projects__task-hours">{formatMinutes(minutesByTask.get(task.id) ?? 0)}</span>
                          {/* Archiving a task deactivates the record — the name
                              still has to resolve on every historical entry
                              that used it. */}
                          <button
                            type="button"
                            className="projects__task-remove"
                            onClick={() => deleteTask(task)}
                            aria-label={`Archive ${task.name}`}
                          >
                            Archive
                          </button>
                        </div>
                      ))}
                      {projectTasks.length > TASKS_SHOWN && allTasksFor !== project.id && (
                        <button
                          type="button"
                          className="projects__task-more projects__task-more--action"
                          onClick={() => setAllTasksFor(project.id)}
                        >
                          Show {projectTasks.length - TASKS_SHOWN} more {projectTasks.length - TASKS_SHOWN === 1 ? "task" : "tasks"}
                        </button>
                      )}
                      {newTaskFor === project.id ? (
                        <div className="projects__task">
                          <input
                            className="input input--wide"
                            placeholder="New task name"
                            aria-label="New task name"
                            value={newTaskName}
                            onChange={(e) => setNewTaskName(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") createTask(project.id);
                              if (e.key === "Escape") openTaskField(null);
                            }}
                            onBlur={() => createTask(project.id)}
                            autoFocus
                          />
                        </div>
                      ) : (
                        <button
                          type="button"
                          className="projects__task-add"
                          onClick={() => openTaskField(project.id)}
                        >
                          New task
                        </button>
                      )}
                      {archivedTasks.length > 0 && (
                        <button
                          type="button"
                          className="projects__task-more projects__task-more--action"
                          aria-expanded={archivedFor === project.id}
                          onClick={() => setArchivedFor((cur) => (cur === project.id ? null : project.id))}
                        >
                          {archivedFor === project.id ? "Hide" : "Show"} {archivedTasks.length} archived {archivedTasks.length === 1 ? "task" : "tasks"}
                        </button>
                      )}
                      {archivedFor === project.id && archivedTasks.map((task) => (
                        <div key={task.id} className="projects__task">
                          <span className="projects__task-name t-secondary">{task.name}</span>
                          <span className="projects__task-hours">{formatMinutes(minutesByTask.get(task.id) ?? 0)}</span>
                          <button
                            type="button"
                            className="projects__task-remove"
                            onClick={() => restoreTask(task).catch(() => { /* toasted by hook */ })}
                            aria-label={`Restore ${task.name}`}
                          >
                            Restore
                          </button>
                        </div>
                      ))}
                      <div className="projects__task-more" style={{ display: "flex", gap: 16 }}>
                        <button
                          type="button"
                          className="field-row__action is-inline"
                          onClick={() => openDraft({
                            editingId: project.id,
                            name: project.name,
                            description: project.description ?? "",
                            color: project.color || DEFAULT_PROJECT_COLOR,
                            ratio: project.ratio !== undefined ? String(project.ratio) : "",
                            jiraTicket: project.jiraTicket ?? "",
                          })}
                        >
                          Edit project
                        </button>
                        {project.isActive ? (
                          <button type="button" className="field-row__action is-inline" onClick={() => archiveProject(project)}>
                            Archive
                          </button>
                        ) : (
                          <button type="button" className="field-row__action is-inline" onClick={() => restoreProject(project)}>
                            Restore
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </React.Fragment>
              );
            })}
          </ListCard>
          {hidden > 0 && (
            <button type="button" className="projects__more" onClick={() => setVisible((n) => n + PAGE_SIZE)}>
              Show {hidden} more
            </button>
          )}
        </>
      )}

      <FloatingActionBar
        hint={`Archiving keeps a project's history in reports and exports. ${archivedCount} archived.`}
      >
        <Pill tone="primary" onClick={() => openDraft(emptyDraft(takenColors))}>New project</Pill>
      </FloatingActionBar>

      {draft && (
        <Sheet
          label={draft.editingId ? "Edit project" : "New project"}
          onClose={closeDraft}
          busy={saving}
          // Esc and the backdrop are the dismissals nobody aims; once something
          // has been typed they do nothing, and Cancel is the deliberate way out.
          keepOnEscape={isDirty}
          keepOnBackdropClick={isDirty}
          narrow
        >
          <h2 className="t-title1">{draft.editingId ? "Edit project" : "New project"}</h2>

          <div className="sheet__section field-list">
            <div className="field-row">
              <label className="field-row__label" htmlFor="project-name">Name</label>
              <span className="field-row__value">
                <input
                  id="project-name" className="field-row__input"
                  value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  maxLength={100} autoFocus data-autofocus
                />
              </span>
            </div>
            <div className="field-row">
              <label className="field-row__label" htmlFor="project-desc">Description</label>
              <span className="field-row__value">
                <input
                  id="project-desc" className="field-row__input" placeholder="Optional"
                  value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                  maxLength={500}
                />
              </span>
            </div>
            <div className="field-row">
              <label className="field-row__label" htmlFor="project-ratio">Billed to</label>
              <span className="field-row__value">
                <input
                  id="project-ratio" className="field-row__input" type="number" step="1" min="0"
                  style={{ maxWidth: 110 }} placeholder="Ratio"
                  /* A billing account identifier, never a multiplier (#71). */
                  aria-label="Ratio — the billing account this project's time is billed to"
                  value={draft.ratio} onChange={(e) => setDraft({ ...draft, ratio: e.target.value })}
                />
                <span className="field-row__sep" aria-hidden="true">·</span>
                <input
                  className="field-row__input" style={{ maxWidth: 140 }} placeholder="Jira Ticket"
                  aria-label="Default Jira ticket for this project's entries"
                  value={draft.jiraTicket} onChange={(e) => setDraft({ ...draft, jiraTicket: e.target.value })}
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

          <div className="sheet__section">
            <div className="t-group-label t-secondary" style={{ marginBottom: 10 }}>Colour</div>
            <div className="swatches">
              {PALETTE.map(({ hex: colour, name }) => {
                const taken = takenColors.has(colour.toLowerCase()) && colour !== draft.color;
                return (
                  <button
                    key={colour}
                    type="button"
                    className={`swatch${draft.color === colour ? " swatch--on" : ""}`}
                    style={{ "--pc": colour } as React.CSSProperties}
                    disabled={taken}
                    onClick={() => setDraft({ ...draft, color: colour })}
                    /* The palette's own names, not the hex: "#003346" is
                       nothing a screen-reader user can pick between. */
                    aria-label={taken ? `${name}, already used by another project` : name}
                    aria-pressed={draft.color === colour}
                  />
                );
              })}
            </div>
            <p className="sheet__note">
              A colour identifies this project on every bar, dot and calendar block, so the ones
              already in use are unavailable.
            </p>
          </div>

          <div className="sheet__foot">
            <div className="sheet__foot-right">
              <Pill tone="quiet" onClick={closeDraft} disabled={saving}>Cancel</Pill>
              <Pill tone="primary" onClick={saveDraft} disabled={!draft.name.trim() || saving}>Save</Pill>
            </div>
          </div>
        </Sheet>
      )}
    </>
  );
};
