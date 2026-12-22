import { useSyncExternalStore } from "react";
import { getCurrentUser } from "../services/userService";

// Whether the bare-letter shortcuts are live, per environment + user, with the
// same key scoping as the weekly target. On unless somebody turned them off.
//
// Off has to be possible at all because of WCAG 2.1.4: speech input types
// stray letters, and to those users "n" opening a sheet mid-sentence is the
// app acting by itself. The timer chord isn't covered — it needs a modifier.
const KEY_PREFIX = "tt_single_key_shortcuts:";

/** What was chosen this session, for when storage refuses to keep it. */
const chosen = new Map<string, boolean>();
const listeners = new Set<() => void>();

function storageKey(): string {
  const user = getCurrentUser();
  return `${KEY_PREFIX}${user.environmentId}:${user.id}`;
}

export function readSingleKeyShortcuts(): boolean {
  let key: string;
  try { key = storageKey(); } catch { return true; } // no user yet
  try {
    const raw = localStorage.getItem(key);
    if (raw !== null) return raw !== "off";
  } catch { /* storage unavailable — fall through to this session's choice */ }
  return chosen.get(key) ?? true;
}

export function setSingleKeyShortcuts(enabled: boolean): void {
  const key = storageKey();
  chosen.set(key, enabled);
  try {
    localStorage.setItem(key, enabled ? "on" : "off");
  } catch { /* in-memory only */ }
  listeners.forEach((notify) => notify());
}

function subscribe(notify: () => void): () => void {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
}

export function useSingleKeyShortcuts(): boolean {
  return useSyncExternalStore(subscribe, readSingleKeyShortcuts);
}
