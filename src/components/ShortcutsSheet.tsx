import React from "react";
import { Sheet } from "./Sheet";
import { Pill } from "./Pill";
import { setSingleKeyShortcuts, useSingleKeyShortcuts } from "../hooks/useSingleKeyShortcuts";

interface Props {
  /** "⌘ ." or "Ctrl + ." — the timer chord differs by platform. */
  timerChord: string;
  isManager: boolean;
  onClose: () => void;
}

/**
 * The short list `?` opens. It is the only place the single-key shortcuts are
 * written down, so a row here has to be a shortcut that exists.
 */
export const ShortcutsSheet: React.FC<Props> = ({ timerChord, isManager, onClose }) => {
  const singleKeys = useSingleKeyShortcuts();
  const pages = isManager ? "1 – 6" : "1 – 5";
  const rows: { keys: string; what: string }[] = [
    { keys: timerChord, what: "Start or stop the timer, from any page" },
    { keys: pages, what: "Go to a page, in the order of the sidebar" },
    { keys: "N", what: "New entry (Timer, Timesheet, Calendar)" },
    { keys: "[  ]", what: "Previous / next week (Calendar)" },
    { keys: "T", what: "Back to this week (Calendar)" },
    { keys: "Shift + arrows", what: "Nudge the focused block (Calendar)" },
    { keys: "?", what: "This list" },
  ];
  return (
    <Sheet label="Keyboard shortcuts" onClose={onClose} narrow>
      <h2 className="t-title2">Keyboard shortcuts</h2>
      <dl className="shortcuts">
        {rows.map((r) => (
          <div key={r.keys} className="shortcuts__row">
            <dt className="shortcuts__keys t-subhead">{r.keys}</dt>
            <dd className="shortcuts__what t-subhead t-secondary">{r.what}</dd>
          </div>
        ))}
      </dl>
      <label className="check-row t-subhead">
        <input
          type="checkbox"
          checked={singleKeys}
          onChange={(e) => setSingleKeyShortcuts(e.target.checked)}
        />
        Single-key shortcuts
      </label>
      <p className="sheet__note">
        Turn these off if you use speech input or press keys by accident. {timerChord} and Shift + arrows
        keep working. Single keys do nothing while you are typing in a field or a sheet is open.
      </p>
      <div className="sheet__foot">
        <div className="sheet__foot-right">
          <Pill tone="primary" onClick={onClose}>Done</Pill>
        </div>
      </div>
    </Sheet>
  );
};
