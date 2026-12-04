import { describe, it, expect } from "vitest";
import css from "./styles.css?raw";

/**
 * The ten `.t-*` steps are the whole type scale (CLAUDE.md). Nothing asserted
 * it, so 14px and 16px crept in beside it (#202). A size outside the scale is
 * either a step that should be used or a step that should be argued for in
 * DECISIONS.md and added here — not a one-off.
 */
const SCALE = new Set([96, 56, 34, 28, 22, 17, 15, 13, 12]);

describe("type scale", () => {
  it("declares no font-size outside the .t-* steps", () => {
    const stray = [...css.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/g)]
      .map((m) => Number(m[1]))
      .filter((px) => !SCALE.has(px));
    expect(stray).toEqual([]);
  });
});
