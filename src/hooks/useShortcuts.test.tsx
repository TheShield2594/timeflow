import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, act } from "@testing-library/react";
import { useShortcuts } from "./useShortcuts";
import { setSingleKeyShortcuts, useSingleKeyShortcuts } from "./useSingleKeyShortcuts";
import { ShortcutsSheet } from "../components/ShortcutsSheet";

vi.mock("@microsoft/power-apps/app", () => ({ getContext: vi.fn() }));
vi.mock("../services/userService", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../services/userService")>()),
  getCurrentUser: () => ({ id: "user-1", email: "u@example.com", displayName: "U", environmentId: "env-1" }),
}));

const run = vi.fn();
const Probe = () => {
  useShortcuts({ n: run, "[": run });
  return (
    <div>
      <input aria-label="field" />
      <select aria-label="pick"><option>a</option></select>
    </div>
  );
};

afterEach(() => { cleanup(); setSingleKeyShortcuts(true); localStorage.clear(); vi.clearAllMocks(); });

describe("useShortcuts", () => {
  it("runs the handler for a bare key, case-insensitively", () => {
    render(<Probe />);
    fireEvent.keyDown(document.body, { key: "n" });
    fireEvent.keyDown(document.body, { key: "N" });
    fireEvent.keyDown(document.body, { key: "[" });
    expect(run).toHaveBeenCalledTimes(3);
  });

  it("ignores a key it has no handler for", () => {
    render(<Probe />);
    fireEvent.keyDown(document.body, { key: "x" });
    expect(run).not.toHaveBeenCalled();
  });

  it("is inert while typing in a field or a select", () => {
    const { getByLabelText } = render(<Probe />);
    fireEvent.keyDown(getByLabelText("field"), { key: "n" });
    fireEvent.keyDown(getByLabelText("pick"), { key: "n" });
    expect(run).not.toHaveBeenCalled();
  });

  it("is inert with a modifier held, or on key repeat", () => {
    render(<Probe />);
    fireEvent.keyDown(document.body, { key: "n", ctrlKey: true });
    fireEvent.keyDown(document.body, { key: "n", metaKey: true });
    fireEvent.keyDown(document.body, { key: "n", altKey: true });
    fireEvent.keyDown(document.body, { key: "n", repeat: true });
    expect(run).not.toHaveBeenCalled();
  });

  it("is inert while a sheet is open (#191)", () => {
    render(<Probe />);
    const sheet = document.createElement("div");
    sheet.setAttribute("aria-modal", "true");
    document.body.appendChild(sheet);
    fireEvent.keyDown(document.body, { key: "n" });
    sheet.remove();
    expect(run).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: "n" });
    expect(run).toHaveBeenCalledTimes(1);
  });

  // Speech input types stray letters, so there has to be a way out (WCAG 2.1.4).
  it("does nothing once turned off from the shortcuts list, until turned back on", () => {
    render(<Probe />);
    const sheet = render(<ShortcutsSheet timerChord="Ctrl + ." isManager={false} onClose={vi.fn()} />);
    const toggle = screen.getByLabelText<HTMLInputElement>("Single-key shortcuts");
    expect(toggle.checked).toBe(true);
    fireEvent.click(toggle);
    expect(toggle.checked).toBe(false);
    sheet.unmount();

    fireEvent.keyDown(document.body, { key: "n" });
    expect(run).not.toHaveBeenCalled();
    expect(localStorage.getItem("tt_single_key_shortcuts:env-1:user-1")).toBe("off");

    setSingleKeyShortcuts(true);
    fireEvent.keyDown(document.body, { key: "n" });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it.each([null, "on"])("stays off for the session when storage refuses to keep the choice (stored: %s)", (stored) => {
    if (stored) localStorage.setItem("tt_single_key_shortcuts:env-1:user-1", stored);
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("denied"); });
    render(<Probe />);
    setSingleKeyShortcuts(false);
    set.mockRestore();
    fireEvent.keyDown(document.body, { key: "n" });
    expect(run).not.toHaveBeenCalled();
  });

  it("shows a choice made in another tab", () => {
    const Hint = () => <p>{useSingleKeyShortcuts() ? "on" : "off"}</p>;
    render(<Hint />);
    const key = "tt_single_key_shortcuts:env-1:user-1";
    localStorage.setItem(key, "off"); // the other tab's write; only the event reaches this one
    act(() => { window.dispatchEvent(new StorageEvent("storage", { key, newValue: "off" })); });
    expect(screen.getByText("off")).toBeTruthy();
  });
});
