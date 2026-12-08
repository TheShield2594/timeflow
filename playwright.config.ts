import { defineConfig, devices } from "@playwright/test";

// The app's tsconfig carries no Node types, and this file only reads one value.
declare const process: { env: Record<string, string | undefined> };

/**
 * The browser tripwire (#214): a handful of flows that jsdom can't exercise,
 * run against `npm run dev` on its mock data — no Power Apps needed.
 *
 * Pinned to America/New_York for the same reason vitest.config.ts is: on a UTC
 * runner every day is 24 hours and the DST class of bug (#87) can't show.
 */
export default defineConfig({
  testDir: "e2e",
  // Flows share nothing, but each one drives a real page; running them one at
  // a time keeps the dev server and a small CI runner out of the failure story.
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    ...devices["Desktop Chrome"],
    baseURL: "http://localhost:5173",
    // A desktop width where the calendar grid, not its narrow list, is drawn.
    viewport: { width: 1366, height: 900 },
    timezoneId: "America/New_York",
    locale: "en-US",
    trace: "off",
    screenshot: "only-on-failure",
  },
  webServer: {
    // --open false: vite.config.ts opens a browser tab, which has no place in CI.
    command: "npx vite --port 5173 --strictPort --open false",
    url: "http://localhost:5173",
    reuseExistingServer: !process.env.CI,
    env: { TZ: "America/New_York" },
  },
});
