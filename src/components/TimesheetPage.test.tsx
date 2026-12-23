/**
 * The Timesheet is the page people actually reconcile their week on, and it
 * was entirely untested (#114). What matters here is the arithmetic — which
 * entries land in the range, and which holes the page claims are in a day —
 * because a filter that quietly drops an entry produces a total that is wrong
 * in the direction nobody checks.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { screen, cleanup, fireEvent, within } from "@testing-library/react";
import { TimesheetPage } from "./TimesheetPage";
import { renderWithData, TEST_WORKING_HOURS } from "../test/dataHarness";
import { addDaysStr, friendlyDate, localDateStr } from "../utils/dates";
import { rangeLabel } from "../utils/ranges";
import { exportToCSV } from "../services/csvExport";
import type { Project, TimeEntry } from "../types";

// The SDK's app entrypoint has an extensionless internal import that Node's
// ESM resolver can't follow, which is why userService used to be replaced
// wholesale here. Stubbing just that one module lets the real userService
// load, so the mock below can spread it.
vi.mock("@microsoft/power-apps/app", () => ({ getContext: vi.fn() }));
vi.mock("../services/userService", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../services/userService")>()),
  getCurrentUser: () => ({ id: "user-1", email: "user1@example.com", displayName: "User One", environmentId: "env-1" }),
}));
vi.mock("../generated", () => ({ MicrosoftDataverseService: {} }));
vi.mock("../services/csvExport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../services/csvExport")>()),
  exportToCSV: vi.fn(),
}));

const projects: Project[] = [
  { id: "p1", name: "Alpha", color: "#719500", isActive: true, createdAt: "" },
  { id: "p2", name: "Beta", color: "#00739F", isActive: false, createdAt: "" },
];

const today = localDateStr();

/** Days back from today. */
const daysAgo = (n: number) => addDaysStr(today, -n);

function entry(over: Partial<TimeEntry> & { id: string; date: string }): TimeEntry {
  return {
    projectId: "p1",
    startTime: `${over.date}T09:00:00`,
    endTime: `${over.date}T10:00:00`,
    durationMinutes: 60,
    userId: "user-1",
    userDisplayName: "User One",
    ...over,
  };
}

/**
 * Renders on an explicit custom range rather than the default "This week".
 *
 * Dates relative to `today` land in different weeks depending on which day the
 * suite happens to run, so a test that asserts on grouping has to say what
 * window it means rather than inherit one.
 */
function renderPage(entries: TimeEntry[], opts: { from?: string; to?: string } = {}) {
  const result = renderWithData(
    <TimesheetPage workingHours={TEST_WORKING_HOURS} onContinue={vi.fn()} timerBusy={false} />,
    { entries, projects },
  );
  fireEvent.click(screen.getByRole("radio", { name: "Custom" }));
  fireEvent.change(screen.getByLabelText("From"), { target: { value: opts.from ?? daysAgo(40) } });
  fireEvent.change(screen.getByLabelText("To"), { target: { value: opts.to ?? today } });
  return result;
}

beforeEach(() => { localStorage.clear(); });
afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("TimesheetPage totals", () => {
  it("totals only the entries inside the selected range", () => {
    // The 45-day-old entry is outside the 40-day window and must not reach the
    // total — this is the number people bill from.
    renderPage([
      entry({ id: "a", date: daysAgo(1), durationMinutes: 90 }),
      entry({ id: "b", date: daysAgo(2), durationMinutes: 30 }),
      entry({ id: "c", date: daysAgo(45), durationMinutes: 600 }),
    ]);

    expect(screen.getByText(new RegExp(`^2h ${rangeLabel(daysAgo(40), today)}$`))).toBeTruthy();
  });

  it("groups entries by day, newest first, with a per-day total", () => {
    renderPage([
      entry({ id: "a", date: daysAgo(3), durationMinutes: 60, description: "Older" }),
      entry({ id: "b", date: daysAgo(1), durationMinutes: 30, description: "Newer" }),
      // Its own slot: two entries on the fixture's default 9–10 would overlap,
      // and the total would rightly carry the overlap mark (#206).
      entry({
        id: "c", date: daysAgo(1), durationMinutes: 45, description: "Newer too",
        startTime: `${daysAgo(1)}T11:00:00`, endTime: `${daysAgo(1)}T11:45:00`,
      }),
    ]);

    // Weekdays with nothing logged get a group of their own (see "missed
    // days" below); this is about the groups that hold entries.
    const totals = Array.from(document.querySelectorAll(".timesheet__group"))
      .filter((group) => group.querySelector(".list-row"))
      .map((group) => group.querySelector(".timesheet__group-total")!.textContent);
    expect(totals).toEqual(["1h 15m", "1h"]);
  });

  it("marks a day total that counts overlapping entries twice (#206)", () => {
    // An 8-hour entry laid over a normal morning: the total is the sum of the
    // durations, as before, but no longer silent about it.
    renderPage([
      entry({ id: "a", date: daysAgo(1), description: "Morning" }),
      entry({
        id: "b", date: daysAgo(1), description: "Firewall rules", durationMinutes: 480,
        startTime: `${daysAgo(1)}T08:00:00`, endTime: `${daysAgo(1)}T16:00:00`,
      }),
    ]);
    const group = Array.from(document.querySelectorAll(".timesheet__group"))
      .find((g) => g.querySelector(".list-row"))!;
    const total = group.querySelector(".timesheet__group-total")!;
    expect(total.textContent).toBe("9h, including 1h overlap");
    expect(total.querySelector(".overlap-mark")).toBeTruthy();
  });
});

/** The day group for one date, found by the heading it's drawn under. */
function groupFor(date: string): HTMLElement {
  return screen.getByText(friendlyDate(date)).closest<HTMLElement>(".timesheet__group")!;
}

/** The most recent weekday strictly before today that isn't in `exclude`. */
function pastWeekday(exclude: string[] = []): string {
  for (let n = 1; ; n++) {
    const date = daysAgo(n);
    const weekday = new Date(`${date}T00:00:00`).getDay();
    if (weekday !== 0 && weekday !== 6 && !exclude.includes(date)) return date;
  }
}

describe("TimesheetPage missed days", () => {
  it("lists a weekday with nothing logged as one full working-day gap", () => {
    // The Friday reconcile: the day you forgot is the biggest hole in the week,
    // and it used to be the one day the page didn't show at all.
    const logged = pastWeekday();
    const missed = pastWeekday([logged]);
    renderPage([entry({ id: "a", date: logged })], { from: missed, to: logged });

    const group = groupFor(missed);
    const gap = group.querySelector(".list-gap-row")!;
    expect(gap.textContent).toMatch(/8:00 AM – 6:00 PM/);
    expect(within(group).getByRole("button", { name: "Fill it" })).toBeTruthy();
  });

  it("leaves weekends out, and stays out of a search", () => {
    const entries = Array.from({ length: 3 }, (_, i) => entry({ id: `e${i}`, date: daysAgo(i + 1) }));
    renderPage(entries, { from: daysAgo(14) });

    for (const group of document.querySelectorAll(".timesheet__group")) {
      if (group.querySelector(".list-row")) continue;
      const heading = group.querySelector(".timesheet__group-day")!.textContent!;
      expect(heading).not.toMatch(/Saturday|Sunday/);
    }

    fireEvent.change(screen.getByLabelText(/Search entries/), { target: { value: "anything" } });
    expect(document.querySelectorAll(".list-gap-row").length).toBe(0);
  });
});

describe("TimesheetPage copy a worked day onto a missed one", () => {
  /** A missed weekday and the weekday worked just before it. */
  function missedAfterWorked() {
    const missed = pastWeekday();
    let worked = addDaysStr(missed, -1);
    while ([0, 6].includes(new Date(`${worked}T00:00:00`).getDay())) worked = addDaysStr(worked, -1);
    return { missed, worked };
  }

  it("offers the previous worked day, and writes its entries onto the missed one as a single act", () => {
    const { missed, worked } = missedAfterWorked();
    const createEntries = vi.fn().mockResolvedValue(2);
    renderWithData(
      <TimesheetPage workingHours={TEST_WORKING_HOURS} onContinue={vi.fn()} timerBusy={false} />,
      {
        entries: [
          entry({ id: "a", date: worked, description: "Standup", taskId: "t1", ratio: 3 }),
          entry({ id: "b", date: worked, startTime: `${worked}T13:00:00`, endTime: `${worked}T15:00:00`, durationMinutes: 120 }),
        ],
        projects,
        createEntries,
      },
    );
    fireEvent.click(screen.getByRole("radio", { name: "Custom" }));
    fireEvent.change(screen.getByLabelText("From"), { target: { value: worked } });
    fireEvent.change(screen.getByLabelText("To"), { target: { value: missed } });

    fireEvent.click(within(groupFor(missed)).getByRole("button", { name: /^Copy / }));

    expect(createEntries).toHaveBeenCalledTimes(1);
    const [copies, message] = createEntries.mock.calls[0];
    expect(copies).toHaveLength(2);
    expect(copies[0]).toMatchObject({ projectId: "p1", taskId: "t1", ratio: 3, date: missed });
    expect(copies[0]).not.toHaveProperty("description");
    expect(message(2)).toMatch(/^Copied 2 entries from \w+ to \w+\.$/);
  });

  it("offers nothing when no earlier worked day is loaded, or inside a worked day", () => {
    const logged = pastWeekday();
    const missed = pastWeekday([logged]);
    renderPage([entry({ id: "a", date: logged })], { from: missed, to: logged });
    expect(screen.queryByRole("button", { name: /^Copy / })).toBeNull();
  });
});

describe("TimesheetPage shortcuts (#207)", () => {
  it("N opens a new-entry sheet, but not while typing in the search box", () => {
    renderPage([entry({ id: "a", date: daysAgo(1) })]);
    const search = screen.getByLabelText(/Search entries/);
    fireEvent.keyDown(search, { key: "n" });
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.keyDown(document.body, { key: "n" });
    expect(screen.getByRole("dialog")).toBeTruthy();
  });
});

describe("TimesheetPage filtering", () => {
  it("announces what a search found, from a region that was there before it", () => {
    renderPage([entry({ id: "a", date: daysAgo(1), description: "Standup" })]);
    // The toast container has regions of its own.
    const region = () => screen.getAllByRole("status").find((el) => el.className === "visually-hidden")!;
    const status = region();
    expect(status.textContent).toBe("");

    const box = screen.getByLabelText(/Search entries/);
    fireEvent.change(box, { target: { value: "standup" } });
    expect(status.textContent).toBe("1 entry found");
    fireEvent.change(box, { target: { value: "zzz" } });
    expect(status.textContent).toBe("No entries match “zzz”");
    expect(region()).toBe(status);
    expect(screen.getByText("No entry matches that")).toBeTruthy();
  });

  it("announces no result while part of the range is still unread", () => {
    renderWithData(
      <TimesheetPage workingHours={TEST_WORKING_HOURS} onContinue={vi.fn()} timerBusy={false} />,
      { projects, entries: [], loadedRange: null, rangeLoading: true },
    );
    fireEvent.change(screen.getByLabelText(/Search entries/), { target: { value: "standup" } });
    const status = screen.getAllByRole("status").find((el) => el.className === "visually-hidden")!;
    expect(status.textContent).toBe("");
  });

  it("searches description, project name and ticket together", () => {
    renderPage([
      entry({ id: "a", date: daysAgo(1), description: "Standup" }),
      entry({ id: "b", date: daysAgo(1), description: "Invoicing", jiraTicket: "FIN-12" }),
    ]);

    const box = screen.getByLabelText(/Search entries/);
    fireEvent.change(box, { target: { value: "fin-12" } });
    expect(screen.queryByText("Standup")).toBeNull();
    expect(screen.getByText("Invoicing")).toBeTruthy();

    // Project name matches too, so both come back.
    fireEvent.change(box, { target: { value: "alpha" } });
    expect(screen.getByText("Standup")).toBeTruthy();
    expect(screen.getByText("Invoicing")).toBeTruthy();
  });
});

describe("TimesheetPage untracked gaps", () => {
  it("puts a gap between the two entries it separates, in time order", () => {
    // Three tracked spans across an 08:00–18:00 day, with an hour missing
    // between the first two. Collected into a block at the foot of the day, a
    // gap reads as a footnote about the day; sitting where it happened, it
    // reads as the part of the afternoon nobody accounted for.
    const date = daysAgo(1);
    renderPage([
      entry({ id: "a", date, description: "Standup", startTime: `${date}T09:00:00`, endTime: `${date}T10:00:00` }),
      entry({ id: "b", date, description: "Invoicing", startTime: `${date}T11:00:00`, endTime: `${date}T18:00:00` }),
    ]);

    const card = groupFor(date).querySelector(".list-card")!;
    const lines = [...card.children].map((el) =>
      el.classList.contains("list-gap-row")
        ? `gap ${el.textContent!.match(/\d{1,2}:\d{2} [AP]M – \d{1,2}:\d{2} [AP]M/)![0]}`
        : el.querySelector(".list-row__title")!.textContent
    );
    expect(lines).toEqual([
      "Invoicing",
      "gap 10:00 AM – 11:00 AM",
      "Standup",
      "gap 8:00 AM – 9:00 AM",
    ]);

    const gapRow = card.querySelector<HTMLElement>(".list-gap-row")!;
    expect(within(gapRow).getByRole("button", { name: "Fill it" })).toBeTruthy();
  });

  it("continues any finished entry from its row, unless the timer is busy", () => {
    const date = daysAgo(1);
    const e = entry({ id: "a", date, description: "Standup" });
    const onContinue = vi.fn();
    const { unmount } = renderWithData(
      <TimesheetPage workingHours={TEST_WORKING_HOURS} onContinue={onContinue} timerBusy={false} />,
      { entries: [e], projects },
    );
    fireEvent.click(screen.getByRole("radio", { name: "Custom" }));
    fireEvent.change(screen.getByLabelText("From"), { target: { value: daysAgo(40) } });
    fireEvent.change(screen.getByLabelText("To"), { target: { value: today } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(onContinue).toHaveBeenCalledWith(expect.objectContaining({ id: "a" }));
    unmount();

    renderWithData(
      <TimesheetPage workingHours={TEST_WORKING_HOURS} onContinue={onContinue} timerBusy />,
      { entries: [e], projects },
    );
    fireEvent.click(screen.getByRole("radio", { name: "Custom" }));
    fireEvent.change(screen.getByLabelText("From"), { target: { value: daysAgo(40) } });
    fireEvent.change(screen.getByLabelText("To"), { target: { value: today } });
    expect((screen.getByRole("button", { name: "Continue" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("opens a blank sheet on the gap when 'Fill it' is pressed inside an edit", async () => {
    // The sheet seeds its form once. Unkeyed, the swap to "create" kept the
    // edited entry's description and times, and Save filed a copy of it.
    const date = daysAgo(1);
    const createEntry = vi.fn().mockResolvedValue({});
    renderWithData(<TimesheetPage workingHours={TEST_WORKING_HOURS} onContinue={vi.fn()} timerBusy={false} />, {
      entries: [entry({ id: "a", date, description: "Standup", startTime: `${date}T08:00:00`, endTime: `${date}T10:00:00`, durationMinutes: 120 })],
      projects,
      createEntry,
    });
    fireEvent.click(screen.getByRole("radio", { name: "Custom" }));
    fireEvent.change(screen.getByLabelText("From"), { target: { value: daysAgo(40) } });
    fireEvent.change(screen.getByLabelText("To"), { target: { value: today } });

    fireEvent.click(screen.getByRole("button", { name: "Edit Standup" }));
    const sheet = screen.getByRole("dialog");
    expect((within(sheet).getByLabelText("Description") as HTMLInputElement).value).toBe("Standup");

    fireEvent.click(within(sheet).getByRole("button", { name: "Fill it" }));

    const filled = screen.getByRole("dialog");
    expect((within(filled).getByLabelText("Description") as HTMLInputElement).value).toBe("");
    expect((within(filled).getByLabelText("End time") as HTMLInputElement).value).toBe("18:00");
  });

  it("remounts for a gap that shares the open sheet's date and start", () => {
    // Open the 10 AM–6 PM gap, move its start to noon, and the sheet offers
    // the 10 AM–noon it just uncovered: the same date and the same start as
    // the draft it opened on. A key built from those two didn't change, and
    // the form went on showing noon–6 PM.
    const date = daysAgo(1);
    renderWithData(<TimesheetPage workingHours={TEST_WORKING_HOURS} onContinue={vi.fn()} timerBusy={false} />, {
      entries: [entry({ id: "a", date, description: "Standup", startTime: `${date}T08:00:00`, endTime: `${date}T10:00:00`, durationMinutes: 120 })],
      projects,
    });
    fireEvent.click(screen.getByRole("radio", { name: "Custom" }));
    fireEvent.change(screen.getByLabelText("From"), { target: { value: daysAgo(40) } });
    fireEvent.change(screen.getByLabelText("To"), { target: { value: today } });

    fireEvent.click(within(groupFor(date)).getByRole("button", { name: "Fill it" }));
    const first = screen.getByRole("dialog");
    fireEvent.change(within(first).getByLabelText("Time"), { target: { value: "12:00" } });
    fireEvent.click(within(first).getByRole("button", { name: "Fill it" }));

    const second = screen.getByRole("dialog");
    expect((within(second).getByLabelText("Time") as HTMLInputElement).value).toBe("10:00");
    expect((within(second).getByLabelText("End time") as HTMLInputElement).value).toBe("12:00");
  });

  it("computes gaps from the whole day, not from what the search left showing", () => {
    // Two back-to-back entries fill 09:00–11:00. Searching for one of them
    // hides the other, but the hour it covers is still tracked — a gap
    // computed from the filtered rows would invent a hole at 10:00.
    const date = daysAgo(1);
    renderPage([
      entry({ id: "a", date, description: "Standup", startTime: `${date}T09:00:00`, endTime: `${date}T10:00:00` }),
      entry({ id: "b", date, description: "Invoicing", startTime: `${date}T10:00:00`, endTime: `${date}T11:00:00` }),
    ]);

    fireEvent.change(screen.getByLabelText(/Search entries/), { target: { value: "Standup" } });
    // A search is a view over the day, not a claim about it, so the page stops
    // reporting holes entirely rather than reporting the wrong ones.
    expect(document.querySelectorAll(".list-gap-row").length).toBe(0);
  });
});

describe("TimesheetPage empty states", () => {
  it("steers a first-run user with no projects to Projects, not to a dead-end sheet", () => {
    const onGoToProjects = vi.fn();
    renderWithData(
      <TimesheetPage workingHours={TEST_WORKING_HOURS} onGoToProjects={onGoToProjects} onContinue={vi.fn()} timerBusy={false} />,
      { entries: [], projects: [] },
    );

    fireEvent.click(screen.getByRole("button", { name: /Create a project/ }));
    expect(onGoToProjects).toHaveBeenCalled();
  });

  it("names the last entry rather than saying 'no data'", () => {
    renderWithData(
      <TimesheetPage workingHours={TEST_WORKING_HOURS} onContinue={vi.fn()} timerBusy={false} />,
      { entries: [entry({ id: "old", date: daysAgo(200) })], projects },
    );
    expect(screen.getByText(/Your last entry was/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Log past time" })).toBeTruthy();
  });
});

describe("TimesheetPage paging", () => {
  it("shows the first 30 days and reveals the rest on demand", () => {
    const entries = Array.from({ length: 35 }, (_, i) =>
      entry({ id: `e${i}`, date: daysAgo(i), description: `Day ${i}` })
    );
    renderPage(entries, { from: daysAgo(40) });

    expect(screen.queryByText("Day 32")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Show \d+ more days/ }));
    expect(screen.getByText("Day 32")).toBeTruthy();
  });

  it("resets paging when the search changes, so 'Show more' state can't carry over", () => {
    const entries = Array.from({ length: 35 }, (_, i) =>
      entry({ id: `e${i}`, date: daysAgo(i), description: `Day ${i}` })
    );
    renderPage(entries, { from: daysAgo(40) });

    fireEvent.click(screen.getByRole("button", { name: /Show \d+ more/ }));
    expect(screen.getByText("Day 32")).toBeTruthy();

    // Search for something every entry matches: the list is the same length,
    // but the page count has to start over.
    fireEvent.change(screen.getByLabelText(/Search entries/), { target: { value: "Day" } });
    expect(screen.queryByText("Day 32")).toBeNull();
  });
});

describe("TimesheetPage export", () => {
  it("bills under the same rounding rule as Reports", () => {
    // The two personal exports used to disagree: Reports rounded, the
    // Timesheet didn't, so one range came out as two different invoices.
    localStorage.setItem("tt_export_rounding", "up15");
    renderPage([entry({ id: "a", date: daysAgo(1), durationMinutes: 7 })]);

    expect((screen.getByLabelText("Rounding applied to exported durations") as HTMLSelectElement).value).toBe("up15");
    fireEvent.click(screen.getByRole("button", { name: "Export CSV" }));
    expect(vi.mocked(exportToCSV).mock.calls[0][4]).toBe("up15");
  });
});

describe("TimesheetPage running row (#186)", () => {
  afterEach(() => { vi.useRealTimers(); });

  const running = (date: string, startTime: string): TimeEntry =>
    entry({ id: "run", date, startTime, endTime: undefined, durationMinutes: undefined });

  it("counts a timer started before midnight from when it started, not from 0", () => {
    // Tuesday 00:45; the timer has run since 23:30 on Monday.
    vi.useFakeTimers({ now: new Date("2026-03-10T00:45:00"), shouldAdvanceTime: true });
    renderWithData(
      <TimesheetPage workingHours={TEST_WORKING_HOURS} onContinue={vi.fn()} timerBusy={false} />,
      { entries: [running("2026-03-09", new Date("2026-03-09T23:30:00").toISOString())], projects },
    );
    expect(screen.getAllByText("1h 15m").length).toBeGreaterThan(0);
  });

  it("reads elapsed time across the spring-forward hour, not clock difference", () => {
    // New York, 8 March 2026: 01:00 → 04:00 on the clock is two real hours.
    vi.useFakeTimers({ now: new Date("2026-03-08T04:00:00"), shouldAdvanceTime: true });
    renderWithData(
      <TimesheetPage workingHours={TEST_WORKING_HOURS} onContinue={vi.fn()} timerBusy={false} />,
      { entries: [running("2026-03-08", new Date("2026-03-08T01:00:00").toISOString())], projects },
    );
    expect(screen.getAllByText("2h").length).toBeGreaterThan(0);
    expect(screen.queryByText("3h")).toBeNull();
  });
});

describe("TimesheetPage Jira links", () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  it("links a ticket shaped like a key, and the row still opens for editing", () => {
    vi.stubEnv("VITE_JIRA_BASE_URL", "https://example.atlassian.net");
    renderPage([entry({ id: "a", date: daysAgo(1), description: "Fix login", jiraTicket: "PROJ-12" })]);

    const link = screen.getByRole("link", { name: "Open PROJ-12 in Jira" });
    expect(link.getAttribute("href")).toBe("https://example.atlassian.net/browse/PROJ-12");
    expect(link.getAttribute("rel")).toContain("noopener");

    fireEvent.click(screen.getByRole("button", { name: /Edit Fix login/ }));
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("keeps free text as text, and shows no link when no base URL is set", () => {
    vi.stubEnv("VITE_JIRA_BASE_URL", "https://example.atlassian.net");
    renderPage([entry({ id: "a", date: daysAgo(1), description: "Fix login", jiraTicket: "see the wiki" })]);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText(/see the wiki/)).toBeTruthy();

    cleanup();
    vi.stubEnv("VITE_JIRA_BASE_URL", "");
    renderPage([entry({ id: "b", date: daysAgo(1), description: "Fix login", jiraTicket: "PROJ-12" })]);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText(/PROJ-12/)).toBeTruthy();
  });
});
