import { describe, it, expect, vi, afterEach } from "vitest";
import { render, cleanup, fireEvent } from "@testing-library/react";
import { useShortcuts } from "./useShortcuts";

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

afterEach(() => { cleanup(); vi.clearAllMocks(); });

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
});
