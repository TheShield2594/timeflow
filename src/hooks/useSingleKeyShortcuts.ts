import { useSyncExternalStore } from "react";
import { getCurrentUser } from "../services/userService";

// Whether the bare-letter shortcuts are live, per environment + user, with the
// same key scoping as the weekly target. On unless somebody turned them off.
//
// Off has to be possible at all because of WCAG 2.1.4: speech input types
// stray letters, and to those users "n" opening a sheet mid-sentence is the
// app acting by itself. The timer chord isn't covered — it needs a modifier.
const KEY_PREFIX = "tt_single_key_shortcuts:";

/** Choices storage refused to keep. Only those: they outrank whatever older
 *  value is still readable there, and a saved choice needs no second copy. */
const unsaved = new Map<string, boolean>();
const listeners = new Set<() => void>();

function storageKey(): string {
  const user = getCurrentUser();
  return `${KEY_PREFIX}${user.environmentId}:${user.id}`;
}

export function readSingleKeyShortcuts(): boolean {
  let key: string;
  try { key = storageKey(); } catch { return true; } // no user yet
  const held = unsaved.get(key);
  if (held !== undefined) return held;
  try {
    const raw = localStorage.getItem(key);
    if (raw !== null) return raw !== "off";
  } catch { /* storage unavailable — the default stands */ }
  return true;
}

export function setSingleKeyShortcuts(enabled: boolean): void {
  const key = storageKey();
  try {
    localStorage.setItem(key, enabled ? "on" : "off");
    unsaved.delete(key);
  } catch { unsaved.set(key, enabled); }
  listeners.forEach((notify) => notify());
}

function subscribe(notify: () => void): () => void {
  // Another tab's choice already governs this one's keys, which are checked
  // per press; without this the sidebar would go on advertising "?" regardless.
  // It is also the later choice, so it retires one this tab couldn't save.
  const onStorage = (e: StorageEvent) => {
    if (e.key !== null && !e.key.startsWith(KEY_PREFIX)) return;
    if (e.key === null) unsaved.clear();
    else unsaved.delete(e.key);
    notify();
  };
  listeners.add(notify);
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(notify);
    window.removeEventListener("storage", onStorage);
  };
}

export function useSingleKeyShortcuts(): boolean {
  return useSyncExternalStore(subscribe, readSingleKeyShortcuts);
}
