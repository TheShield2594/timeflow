/**
 * Value-equality for the flat records the entry and project forms use as their
 * draft state.
 *
 * Identity comparison is no help here: both forms are handed a fresh `initial`
 * object on every parent render, so `draft !== initial` is true from the first
 * frame and would make a pristine form look dirty — which is the annoying half
 * of a confirm-on-close (#104).
 */
export function isDirtyDraft<T extends object>(draft: T, pristine: T): boolean {
  return (Object.keys(draft) as (keyof T)[]).some((key) => draft[key] !== pristine[key]);
}

/**
 * The active task in `tasks` that `name` would duplicate, if any. Tasks are
 * shared across the team (D-1, #129), so a second "Code review" fragments the
 * reports the shared list exists to keep whole. Case and surrounding space are
 * ignored; an inactive task doesn't count, since it can't be picked and
 * creating the name afresh is the only way back to it.
 */
export function findDuplicateTask<T extends { name: string; isActive: boolean }>(
  tasks: readonly T[],
  name: string,
): T | undefined {
  const wanted = name.trim().toLowerCase();
  if (!wanted) return undefined;
  return tasks.find((t) => t.isActive && t.name.trim().toLowerCase() === wanted);
}
