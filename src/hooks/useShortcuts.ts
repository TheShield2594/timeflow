import { useEffect, useRef } from "react";
import { readSingleKeyShortcuts } from "./useSingleKeyShortcuts";

/**
 * Whether a keypress belongs to something other than a single-key shortcut.
 *
 * Inert in a field (the letter is text), behind any open sheet (it would act
 * on the page under a must-choose prompt or typed work, #191), with a
 * modifier held (the chord means something to the browser) and on key repeat
 * (one press, one action).
 */
export function shortcutBlocked(e: KeyboardEvent): boolean {
  if (e.defaultPrevented || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return true;
  const el = e.target instanceof HTMLElement ? e.target : null;
  if (el) {
    if (el.isContentEditable) return true;
    if (el.closest("input, textarea, select, [role='textbox'], [role='combobox'], [role='listbox'], [role='menu']")) {
      return true;
    }
  }
  return !!document.querySelector('[aria-modal="true"]');
}

/**
 * Single-key shortcuts, keyed by `KeyboardEvent.key` (letters in lower case).
 *
 * The handlers are read through a ref, so a page can pass fresh closures every
 * render without the listener being torn down and re-added each time. The
 * user's off switch is read here, on the press, so no caller can forget it.
 */
export function useShortcuts(handlers: Readonly<Record<string, () => void>>): void {
  const ref = useRef(handlers);
  ref.current = handlers;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (shortcutBlocked(e)) return;
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      const run = ref.current[key];
      if (!run || !readSingleKeyShortcuts()) return;
      e.preventDefault();
      run();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
