/**
 * Power Apps host path (isPowerAppsHost() === true), where the dev-mock
 * shortcuts are bypassed and the generated SDK is actually called. Covers the
 * update-only semantics (#72) and the read/bootstrap retry behavior (#75) that
 * the dev-mock tests in dataverseService.test.ts can't reach.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const sdk = vi.hoisted(() => ({
  ListRecordsWithOrganization: vi.fn(),
  UpdateOnlyRecordWithOrganization: vi.fn(),
  UpdateRecordWithOrganization: vi.fn(),
  CreateRecordWithOrganization: vi.fn(),
  DeleteRecordWithOrganization: vi.fn(),
}));

const telemetry = vi.hoisted(() => ({ reportTelemetry: vi.fn() }));
vi.mock("./telemetry", () => telemetry);

const ORG = "https://contoso.crm.dynamics.com";

vi.mock("./userService", () => ({
  getCurrentUser: () => ({ id: "user-1", email: "user1@example.com", displayName: "User One", environmentId: "env-1" }),
  isPowerAppsHost: () => true,
  getDataverseOrgUrl: () => ORG,
}));
vi.mock("../generated", () => ({ MicrosoftDataverseService: sdk }));

const {
  updateTimeEntry, updateTask, updateProject, deactivateTask,
  getProjects, getOpenTimerEntry, isNotFoundError,
  getTimeEntries, extractPagingCookie, escapeXmlAttr,
  createProject, createTask, findActiveTaskByName, createDraftTimerEntry, getTasksForProject, odataGuid,
} = await import("./dataverseService");

const ok = (row: Record<string, unknown> = {}) => ({ success: true, data: { dynamicProperties: row } });
const page = (rows: Record<string, unknown>[]) => ({
  success: true,
  data: { value: rows.map((r) => ({ dynamicProperties: r })) },
});
const httpError = (status: number) => Object.assign(new Error(`request failed: ${status}`), { status });

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("updates use update-only (If-Match) rather than upsert", () => {
  it("updateTimeEntry sends If-Match so a deleted draft 404s instead of being recreated", async () => {
    sdk.UpdateOnlyRecordWithOrganization.mockResolvedValue(ok({ ever_timeentriesid: "e1" }));

    await updateTimeEntry("e1", { description: "Did stuff" });

    expect(sdk.UpdateRecordWithOrganization).not.toHaveBeenCalled();
    expect(sdk.UpdateOnlyRecordWithOrganization).toHaveBeenCalledWith(
      "return=representation",
      "application/json",
      "*", // If-Match: the row must already exist
      ORG,
      "ever_timeentrieses",
      "e1",
      expect.objectContaining({ ever_description: "Did stuff" }),
    );
  });

  it("surfaces the 404 from a concurrently deleted row to isNotFoundError callers", async () => {
    sdk.UpdateOnlyRecordWithOrganization.mockRejectedValue(httpError(404));

    const err = await updateTimeEntry("gone", { description: "x" }).catch((e) => e);

    expect(isNotFoundError(err)).toBe(true);
    // A 404 is not transient — no retry storm on a row that will never exist.
    expect(sdk.UpdateOnlyRecordWithOrganization).toHaveBeenCalledTimes(1);
  });

  it("surfaces an envelope-shaped failure without retrying a non-transient error", async () => {
    // The SDK reports some failures as { success: false } rather than throwing.
    sdk.UpdateOnlyRecordWithOrganization.mockResolvedValue({ success: false, data: {}, error: httpError(400) });

    await expect(updateTimeEntry("e1", { description: "x" })).rejects.toThrow(/400/);
    expect(sdk.UpdateOnlyRecordWithOrganization).toHaveBeenCalledTimes(1);
  });

  it("retries an envelope-shaped throttling failure, then gives up", async () => {
    vi.useFakeTimers();
    sdk.UpdateOnlyRecordWithOrganization.mockResolvedValue({ success: false, data: {}, error: httpError(503) });

    const pending = updateTimeEntry("e1", { description: "x" });
    const assertion = expect(pending).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(10_000);
    await assertion;

    expect(sdk.UpdateOnlyRecordWithOrganization).toHaveBeenCalledTimes(3);
  });

  it.each([
    ["updateTask", () => updateTask("t1", { name: "Renamed" }), "ever_workitemses"],
    ["updateProject", () => updateProject("p1", { name: "Renamed" }), "ever_projectses"],
    ["deactivateTask", () => deactivateTask("t1"), "ever_workitemses"],
  ])("%s goes through the update-only operation", async (_label, call, entitySet) => {
    sdk.UpdateOnlyRecordWithOrganization.mockResolvedValue(ok({}));

    await call();

    expect(sdk.UpdateRecordWithOrganization).not.toHaveBeenCalled();
    expect(sdk.UpdateOnlyRecordWithOrganization).toHaveBeenCalledWith(
      "return=representation", "application/json", "*", ORG, entitySet, expect.any(String), expect.any(Object),
    );
  });
});

describe("reads retry transient failures", () => {
  it("retries a throttled page instead of failing the whole load", async () => {
    vi.useFakeTimers();
    sdk.ListRecordsWithOrganization
      .mockRejectedValueOnce(httpError(429))
      .mockResolvedValueOnce(page([{ ever_projectsid: "p1", ever_name: "Alpha", statecode: 0 }]));

    const pending = getProjects();
    await vi.advanceTimersByTimeAsync(2000);
    const projects = (await pending).items;

    expect(sdk.ListRecordsWithOrganization).toHaveBeenCalledTimes(2);
    expect(projects.map((p) => p.id)).toEqual(["p1"]);
  });

  it("retries an unsuccessful result envelope carrying a transient error, then gives up", async () => {
    vi.useFakeTimers();
    sdk.ListRecordsWithOrganization.mockResolvedValue({ success: false, data: {}, error: httpError(503) });

    const pending = getProjects();
    const assertion = expect(pending).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(10_000);
    await assertion;

    expect(sdk.ListRecordsWithOrganization).toHaveBeenCalledTimes(3);
  });

  it("does not retry a non-transient read failure", async () => {
    sdk.ListRecordsWithOrganization.mockRejectedValue(httpError(400));

    await expect(getProjects()).rejects.toThrow();
    expect(sdk.ListRecordsWithOrganization).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// #97: a dropped connection carries no status at all, and used to be thrown
// straight through on the first attempt — the single most common real failure
// was the one case with no retry.
// ---------------------------------------------------------------------------
describe("network-level failures count as transient (#97)", () => {
  it.each([
    ["a dropped connection (TypeError, no status)", new TypeError("Failed to fetch")],
    ["a 502 from the gateway", httpError(502)],
    ["a 504 gateway timeout", httpError(504)],
  ])("retries a read after %s", async (_label, err) => {
    vi.useFakeTimers();
    sdk.ListRecordsWithOrganization
      .mockRejectedValueOnce(err)
      .mockResolvedValueOnce(page([{ ever_projectsid: "p1", ever_name: "Alpha", statecode: 0 }]));

    const pending = getProjects();
    await vi.advanceTimersByTimeAsync(2000);

    expect((await pending).items.map((p) => p.id)).toEqual(["p1"]);
    expect(sdk.ListRecordsWithOrganization).toHaveBeenCalledTimes(2);
  });

  it("retries an update, which re-sends the same fields under If-Match", async () => {
    vi.useFakeTimers();
    sdk.UpdateOnlyRecordWithOrganization
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(ok({ ever_timeentriesid: "e1" }));

    const pending = updateTimeEntry("e1", { description: "Did stuff" });
    await vi.advanceTimersByTimeAsync(2000);
    await pending;

    expect(sdk.UpdateOnlyRecordWithOrganization).toHaveBeenCalledTimes(2);
  });

  // The whole point of the two-tier classification: a create that may already
  // have landed must not be replayed, because the duplicate is a billable hour
  // nobody worked.
  it("does NOT retry a create after an ambiguous failure", async () => {
    vi.useFakeTimers();
    sdk.CreateRecordWithOrganization.mockRejectedValue(new TypeError("Failed to fetch"));

    const pending = createProject({ name: "Alpha", color: "#719500", isActive: true });
    const assertion = expect(pending).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(10_000);
    await assertion;

    expect(sdk.CreateRecordWithOrganization).toHaveBeenCalledTimes(1);
  });

  // 429/503 are different: the service said it refused the request, so nothing
  // was written and a create is safe to replay.
  it("still retries a create after an explicit 429", async () => {
    vi.useFakeTimers();
    sdk.CreateRecordWithOrganization
      .mockRejectedValueOnce(httpError(429))
      .mockResolvedValueOnce(ok({ ever_projectsid: "p9", ever_name: "Alpha" }));

    const pending = createProject({ name: "Alpha", color: "#719500", isActive: true });
    await vi.advanceTimersByTimeAsync(2000);

    expect((await pending).id).toBe("p9");
    expect(sdk.CreateRecordWithOrganization).toHaveBeenCalledTimes(2);
  });

  it("treats an unrecognizable failure as transient while the browser reports itself offline", async () => {
    vi.useFakeTimers();
    const onLine = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    sdk.ListRecordsWithOrganization
      .mockRejectedValueOnce(new Error("something went wrong"))
      .mockResolvedValueOnce(page([{ ever_projectsid: "p1", ever_name: "Alpha", statecode: 0 }]));

    const pending = getProjects();
    await vi.advanceTimersByTimeAsync(2000);
    await pending;

    expect(sdk.ListRecordsWithOrganization).toHaveBeenCalledTimes(2);
    onLine.mockRestore();
  });
});

describe("getOpenTimerEntry distinguishes 'none' from 'could not check'", () => {
  it("returns null only when the query succeeds with no open row", async () => {
    sdk.ListRecordsWithOrganization.mockResolvedValue(page([]));

    await expect(getOpenTimerEntry()).resolves.toBeNull();
  });

  it("returns the open draft when there is one", async () => {
    sdk.ListRecordsWithOrganization.mockResolvedValue(page([{
      ever_timeentriesid: "draft-1",
      _ever_project_value: "proj-1",
      ever_starttime: "2026-06-01T09:00:00Z",
      ever_date: "2026-06-01",
      ever_userid: "user-1",
    }]));

    const open = await getOpenTimerEntry();

    expect(open).toMatchObject({ id: "draft-1", projectId: "proj-1", startTime: "2026-06-01T09:00:00Z" });
    expect(open?.endTime).toBeUndefined();
  });

  it("retries throttling, and rejects rather than reporting 'no open draft'", async () => {
    vi.useFakeTimers();
    sdk.ListRecordsWithOrganization.mockRejectedValue(httpError(429));

    const pending = getOpenTimerEntry();
    const assertion = expect(pending).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(10_000);
    await assertion;

    expect(sdk.ListRecordsWithOrganization).toHaveBeenCalledTimes(3);
  });

  it("recovers when a retry succeeds", async () => {
    vi.useFakeTimers();
    sdk.ListRecordsWithOrganization
      .mockRejectedValueOnce(httpError(503))
      .mockResolvedValueOnce(page([{ ever_timeentriesid: "draft-2", _ever_project_value: "proj-2", ever_starttime: "2026-06-01T09:00:00Z" }]));

    const pending = getOpenTimerEntry();
    await vi.advanceTimersByTimeAsync(2000);

    expect((await pending)?.id).toBe("draft-2");
  });
});

// ---------------------------------------------------------------------------
// FetchXML pagination (#69). getTimeEntries is the only FetchXML-paged read;
// $skiptoken paging (getProjects) is covered alongside it for contrast.
// ---------------------------------------------------------------------------
const FETCH_PAGE_SIZE = 5000;

/** The inner cookie Dataverse expects echoed back, before any encoding. */
const INNER_COOKIE =
  '<cookie page="1"><ever_timeentriesid last="{AAAA-1}" first="{AAAA-2}" /></cookie>';

/** The annotation as Dataverse sends it: wrapper XML whose `pagingcookie`
 *  attribute holds the inner cookie, URL-encoded twice. */
function pagingAnnotation(inner = INNER_COOKIE, pageNumber = 2): string {
  const encoded = encodeURIComponent(encodeURIComponent(inner));
  return `<cookie pagenumber="${pageNumber}" pagingcookie="${encoded}" istracking="False" />`;
}

function entryRow(i: number): Record<string, unknown> {
  return {
    ever_timeentriesid: `e${i}`,
    _ever_project_value: "proj-1",
    ever_starttime: "2026-06-01T09:00:00Z",
    ever_date: "2026-06-01",
    ever_userid: "user-1",
  };
}

/** A FetchXML page envelope carrying `count` rows plus the paging annotation
 *  Dataverse returns on *every* page that yields rows — including the last. */
function fetchPage(count: number, annotation: string | null = pagingAnnotation()) {
  const env: Record<string, unknown> = {
    value: Array.from({ length: count }, (_, i) => ({ dynamicProperties: entryRow(i) })),
  };
  if (annotation) env["@Microsoft.Dynamics.CRM.fetchxmlpagingcookie"] = annotation;
  return { success: true, data: env };
}

/** The FetchXML argument of the nth ListRecords call (1-indexed). */
function fetchXmlArg(call: number): string {
  return sdk.ListRecordsWithOrganization.mock.calls[call - 1][10] as string;
}

describe("extractPagingCookie", () => {
  it("pulls out the inner pagingcookie and double-URL-decodes it", () => {
    expect(extractPagingCookie(pagingAnnotation())).toBe(INNER_COOKIE);
  });

  it("handles single-quoted attributes and XML entities in the annotation", () => {
    const encoded = encodeURIComponent(encodeURIComponent(INNER_COOKIE));
    expect(extractPagingCookie(`<cookie pagingcookie='${encoded}' />`)).toBe(INNER_COOKIE);
    // Percent-encoding leaves nothing XML-special in the value, but unescape
    // anyway rather than depending on that: &amp; must not become a stray "&".
    expect(extractPagingCookie(`<cookie pagingcookie="${encoded.replace(/%/g, "&amp;#")}" />`))
      .toBe(extractPagingCookie(`<cookie pagingcookie="${encoded.replace(/%/g, "&#")}" />`));
  });

  it("returns undefined for an absent, empty or undecodable cookie", () => {
    expect(extractPagingCookie(undefined)).toBeUndefined();
    expect(extractPagingCookie("<cookie istracking='False' />")).toBeUndefined();
    expect(extractPagingCookie('<cookie pagingcookie="" />')).toBeUndefined();
    // A lone "%" is not a valid percent-escape — decoding throws, and we must
    // not send a cookie Dataverse would reject.
    expect(extractPagingCookie('<cookie pagingcookie="%" />')).toBeUndefined();
  });
});

describe("FetchXML paging (#69)", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("asks for an explicit page size so 'short page' is a meaningful test", async () => {
    sdk.ListRecordsWithOrganization.mockResolvedValue(fetchPage(3));

    await getTimeEntries({ from: "2026-06-01", to: "2026-06-30" });

    expect(fetchXmlArg(1)).toContain(`count="${FETCH_PAGE_SIZE}"`);
    expect(fetchXmlArg(1)).toContain('page="1"');
    expect(fetchXmlArg(1)).not.toContain("paging-cookie");
  });

  it("stops after a short page even though the annotation is present", async () => {
    // The old termination rule ("no annotation means done") fired a second,
    // malformed request here and warned about truncation that never happened.
    sdk.ListRecordsWithOrganization.mockResolvedValue(fetchPage(3));

    const { items: entries, truncated } = await getTimeEntries({ from: "2026-06-01", to: "2026-06-30" });

    expect(entries).toHaveLength(3);
    expect(sdk.ListRecordsWithOrganization).toHaveBeenCalledTimes(1);
    expect(truncated).toBeNull();
  });

  it("pages on a full page, echoing the decoded inner cookie", async () => {
    sdk.ListRecordsWithOrganization
      .mockResolvedValueOnce(fetchPage(FETCH_PAGE_SIZE))
      .mockResolvedValueOnce(fetchPage(2));

    const { items: entries, truncated } = await getTimeEntries({ from: "2026-06-01", to: "2026-06-30" });

    expect(entries).toHaveLength(FETCH_PAGE_SIZE + 2);
    expect(sdk.ListRecordsWithOrganization).toHaveBeenCalledTimes(2);

    const secondFetch = fetchXmlArg(2);
    expect(secondFetch).toContain('page="2"');
    // The inner cookie, XML-escaped for the attribute — not the wrapper
    // annotation, and not the still-URL-encoded form.
    expect(secondFetch).toContain(
      'paging-cookie="&lt;cookie page=&quot;1&quot;&gt;&lt;ever_timeentriesid last=&quot;{AAAA-1}&quot; first=&quot;{AAAA-2}&quot; /&gt;&lt;/cookie&gt;"'
    );
    expect(secondFetch).not.toContain("istracking");
    expect(secondFetch).not.toContain("%25");
    expect(truncated).toBeNull();
  });

  it("echoes a cookie containing $ verbatim", async () => {
    // The cookie is spliced in via String.replace, where `$&`, "$`", `$'` and
    // `$n` are substitution patterns on the replacement side — a cookie
    // carrying them would be silently rewritten into a different cookie (#108).
    const dollarCookie = '<cookie page="1"><ever_name last="$&$`$\'$1" /></cookie>';
    sdk.ListRecordsWithOrganization
      .mockResolvedValueOnce(fetchPage(FETCH_PAGE_SIZE, pagingAnnotation(dollarCookie)))
      .mockResolvedValueOnce(fetchPage(1));

    await getTimeEntries({ from: "2026-06-01", to: "2026-06-30" });

    expect(fetchXmlArg(2)).toContain("last=&quot;$&amp;$`$&apos;$1&quot;");
  });

  it("warns rather than silently truncating when a full page has no usable cookie", async () => {
    sdk.ListRecordsWithOrganization.mockResolvedValue(fetchPage(FETCH_PAGE_SIZE, null));

    const { items: entries, truncated } = await getTimeEntries({ from: "2026-06-01", to: "2026-06-30" });

    expect(entries).toHaveLength(FETCH_PAGE_SIZE);
    expect(sdk.ListRecordsWithOrganization).toHaveBeenCalledTimes(1);
    // Returned, not pushed at a module-global handler that may not be wired
    // up yet — this is the read that most often runs during bootstrap (#115).
    expect(truncated).toMatchObject({ entitySet: "ever_timeentrieses", rowsLoaded: FETCH_PAGE_SIZE });
    expect(truncated?.message).toMatch(/may not be shown/);
  });

  it("warns when the page ceiling is hit with data still pending", async () => {
    sdk.ListRecordsWithOrganization.mockResolvedValue(fetchPage(FETCH_PAGE_SIZE));

    const { items: entries, truncated } = await getTimeEntries({ from: "2026-06-01", to: "2026-06-30" });

    // MAX_PAGES = 20, every page full and cookied.
    expect(sdk.ListRecordsWithOrganization).toHaveBeenCalledTimes(20);
    expect(entries).toHaveLength(20 * FETCH_PAGE_SIZE);
    expect(truncated?.reason).toBe("max_pages");
    // The user's toast says "some entries may not be shown", which nobody can
    // act on without knowing which table and how far it got (#111).
    expect(telemetry.reportTelemetry).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "pagination_truncated",
        props: expect.objectContaining({
          entitySet: "ever_timeentrieses",
          reason: "max_pages",
          rowsSoFar: 20 * FETCH_PAGE_SIZE,
        }),
      })
    );
  });

  it("keeps the rows already read when a later page fails", async () => {
    sdk.ListRecordsWithOrganization
      .mockResolvedValueOnce(fetchPage(FETCH_PAGE_SIZE))
      .mockRejectedValue(httpError(400));

    const { items: entries, truncated } = await getTimeEntries({ from: "2026-06-01", to: "2026-06-30" });

    expect(entries).toHaveLength(FETCH_PAGE_SIZE);
    expect(truncated?.reason).toBe("page_error");
    expect(telemetry.reportTelemetry).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "pagination_truncated",
        props: expect.objectContaining({ reason: "page_error", page: 1 }),
      })
    );
  });

  it("still pages $skiptoken-style reads off @odata.nextLink", async () => {
    sdk.ListRecordsWithOrganization
      .mockResolvedValueOnce({
        success: true,
        data: {
          value: [{ dynamicProperties: { ever_projectsid: "p1", ever_name: "A", statecode: 0 } }],
          "@odata.nextLink": "https://contoso.crm.dynamics.com/api/data/v9.2/ever_projectses?$skiptoken=tok1",
        },
      })
      .mockResolvedValueOnce(page([{ ever_projectsid: "p2", ever_name: "B", statecode: 0 }]));

    const { items: projects, truncated } = await getProjects();

    expect(projects.map((p) => p.id)).toEqual(["p1", "p2"]);
    expect(sdk.ListRecordsWithOrganization.mock.calls[1][12]).toBe("tok1");
    expect(truncated).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Dropped response bodies (#70)
// ---------------------------------------------------------------------------
describe("create with a dropped response body (#70)", () => {
  /** What the connector gives back when it drops the body entirely. */
  const emptyBody = { success: true, data: {} };

  it("keeps a created project active instead of archiving it on the spot", async () => {
    sdk.CreateRecordWithOrganization.mockResolvedValue(emptyBody);

    const project = await createProject({
      name: "New", color: "#123456", isActive: true,
    });

    // statecode is absent, so isActive must not be derived (it would be false).
    expect(project.isActive).toBe(true);
    expect(project.name).toBe("New");
    // Nor may the other mapper defaults win: with no ever_color the mapper
    // reports the default indigo, which isFilled() would happily merge over
    // the colour the user actually picked.
    expect(project.color).toBe("#123456");
    // No server id: the caller keeps its optimistic temp id.
    expect(project.id).toBe("");
  });

  it("keeps a created task active", async () => {
    sdk.CreateRecordWithOrganization.mockResolvedValue(emptyBody);

    const task = await createTask({ projectId: "proj-1", name: "T", isActive: true });

    expect(task.isActive).toBe(true);
    expect(task.id).toBe("");
  });

  it("still honours the server's values when the body does come back", async () => {
    sdk.CreateRecordWithOrganization.mockResolvedValue(ok({
      ever_projectsid: "p9", statecode: 1, ever_color: "#abcdef", createdon: "2026-01-02T03:04:05Z",
    }));

    const project = await createProject({ name: "Archived", color: "#000", isActive: true });

    // Present in the row, so these are real data and must win over the input.
    expect(project).toMatchObject({
      id: "p9", isActive: false, color: "#abcdef", createdAt: "2026-01-02T03:04:05Z",
    });
  });

  it("does not rewrite a project's colour, state or creation date when a patch loses its body", async () => {
    sdk.UpdateOnlyRecordWithOrganization.mockResolvedValue(emptyBody);

    const updated = await updateProject("p1", { name: "Renamed" });

    expect(updated.name).toBe("Renamed");
    // Untouched by the patch and unknown in the response — all three must be
    // absent, so a caller merging this over its record keeps what it had.
    // Present-but-fabricated would archive the project, repaint it the default
    // indigo, and restamp its creation date as now.
    expect("isActive" in updated).toBe(false);
    expect("color" in updated).toBe(false);
    expect("createdAt" in updated).toBe(false);
  });

  it("keeps the colour the patch itself set", async () => {
    sdk.UpdateOnlyRecordWithOrganization.mockResolvedValue(emptyBody);

    const updated = await updateProject("p1", { color: "#654321" });

    // Dropping the derived field must not drop the caller's own value with it.
    expect(updated.color).toBe("#654321");
  });

  it("recovers a draft timer id from the open-draft query when the body is dropped", async () => {
    sdk.CreateRecordWithOrganization.mockResolvedValue(emptyBody);
    sdk.ListRecordsWithOrganization.mockResolvedValue(page([{
      ever_timeentriesid: "draft-9",
      _ever_project_value: "proj-1",
      ever_starttime: "2026-06-01T09:00:00Z",
      ever_date: "2026-06-01",
    }]));

    const id = await createDraftTimerEntry({
      projectId: "proj-1", startTime: "2026-06-01T09:00:00Z", date: "2026-06-01",
    });

    expect(id).toBe("draft-9");
  });

  it("matches the read-back row despite Dataverse dropping sub-second precision", async () => {
    sdk.CreateRecordWithOrganization.mockResolvedValue(emptyBody);
    // We send toISOString() with milliseconds; the column comes back rounded
    // to the second. Comparing the strings would reject the row we just wrote
    // and leave this whole fallback dead.
    sdk.ListRecordsWithOrganization.mockResolvedValue(page([{
      ever_timeentriesid: "draft-10",
      _ever_project_value: "proj-1",
      ever_starttime: "2026-06-01T09:00:00Z",
    }]));

    const id = await createDraftTimerEntry({
      projectId: "proj-1", startTime: "2026-06-01T09:00:00.427Z", date: "2026-06-01",
    });

    expect(id).toBe("draft-10");
  });

  it("still refuses a row more than a second away from the session it started", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    sdk.CreateRecordWithOrganization.mockResolvedValue(emptyBody);
    sdk.ListRecordsWithOrganization.mockResolvedValue(page([{
      ever_timeentriesid: "draft-near",
      _ever_project_value: "proj-1",
      ever_starttime: "2026-06-01T09:00:02Z",
    }]));

    const id = await createDraftTimerEntry({
      projectId: "proj-1", startTime: "2026-06-01T09:00:00.000Z", date: "2026-06-01",
    });

    expect(id).toBeNull();
    vi.restoreAllMocks();
  });

  it("reports an unknown draft id rather than adopting an older session's row", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    sdk.CreateRecordWithOrganization.mockResolvedValue(emptyBody);
    // An open row exists, but it started at a different time — it belongs to a
    // previous session, and stopping it in this one's place would corrupt both.
    sdk.ListRecordsWithOrganization.mockResolvedValue(page([{
      ever_timeentriesid: "draft-old",
      _ever_project_value: "proj-1",
      ever_starttime: "2026-05-30T08:00:00Z",
    }]));

    const id = await createDraftTimerEntry({
      projectId: "proj-1", startTime: "2026-06-01T09:00:00Z", date: "2026-06-01",
    });

    expect(id).toBeNull();
    vi.restoreAllMocks();
  });

  it("reports an unknown draft id when the read-back itself fails", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    sdk.CreateRecordWithOrganization.mockResolvedValue(emptyBody);
    sdk.ListRecordsWithOrganization.mockRejectedValue(httpError(400));

    await expect(createDraftTimerEntry({
      projectId: "proj-1", startTime: "2026-06-01T09:00:00Z", date: "2026-06-01",
    })).resolves.toBeNull();
    vi.restoreAllMocks();
  });
});

describe("odataGuid", () => {
  it("passes a GUID through in either case", () => {
    expect(odataGuid("6ba7b810-9dad-11d1-80b4-00c04fd430c8")).toBe("6ba7b810-9dad-11d1-80b4-00c04fd430c8");
    expect(odataGuid("6BA7B810-9DAD-11D1-80B4-00C04FD430C8")).toBe("6BA7B810-9DAD-11D1-80B4-00C04FD430C8");
  });

  it("rejects anything that would change the shape of the filter", () => {
    // These comparisons are unquoted, so there is no quoting to escape into:
    // a value that isn't a GUID is the whole vulnerability (#108).
    expect(() => odataGuid("proj-1 or ever_userid ne null")).toThrow(/Invalid record id/);
    expect(() => odataGuid("alice@contoso.com")).toThrow(/Invalid record id/);
    expect(() => odataGuid("{6ba7b810-9dad-11d1-80b4-00c04fd430c8}")).toThrow(/Invalid record id/);
    expect(() => odataGuid("6ba7b810-9dad-11d1-80b4-00c04fd430c8 ")).toThrow(/Invalid record id/);
    expect(() => odataGuid("")).toThrow(/Invalid record id/);
    expect(() => odataGuid(undefined)).toThrow(/Invalid record id/);
  });
});

describe("getTasksForProject filter", () => {
  it("validates the project id before it reaches the $filter", async () => {
    await expect(getTasksForProject("proj-1 or ever_name ne null")).rejects.toThrow(/Invalid record id/);
    expect(sdk.ListRecordsWithOrganization).not.toHaveBeenCalled();
  });

  it("filters on a real project id", async () => {
    const projectId = "6ba7b810-9dad-11d1-80b4-00c04fd430c8";
    sdk.ListRecordsWithOrganization.mockResolvedValue(page([]));

    await getTasksForProject(projectId);

    expect(String(sdk.ListRecordsWithOrganization.mock.calls[0]))
      .toContain(`_ever_project_value eq ${projectId}`);
  });
});

describe("escapeXmlAttr", () => {
  it("escapes every character that could break out of a FetchXML attribute", () => {
    expect(escapeXmlAttr(`" />< &`)).toBe("&quot; /&gt;&lt; &amp;");
  });

  it("escapes single quotes too, so the result is safe in either quoting style", () => {
    expect(escapeXmlAttr(`it's`)).toBe("it&apos;s");
  });

  it("escapes & first, so an already-escaped entity isn't double-unescaped on the way back", () => {
    // "&lt;" must survive as the literal text "&lt;", not become "<".
    expect(escapeXmlAttr("&lt;")).toBe("&amp;lt;");
  });

  it("leaves ordinary date values untouched", () => {
    expect(escapeXmlAttr("2026-06-01")).toBe("2026-06-01");
    expect(escapeXmlAttr("")).toBe("");
  });

  it("neutralizes a date string that tries to close the condition element", () => {
    const payload = `2026-06-01" /><condition attribute="ever_userid" operator="ne" value="`;
    const escaped = escapeXmlAttr(payload);
    expect(escaped).not.toContain('"');
    expect(escaped).toContain("&quot;");
  });
});

describe("getTimeEntries FetchXML escaping", () => {
  it("escapes the caller-supplied range into the condition attributes", async () => {
    sdk.ListRecordsWithOrganization.mockResolvedValue(fetchPage(1));

    await getTimeEntries({ from: `2026-06-01" /><x a="`, to: "2026-06-30" });

    const xml = fetchXmlArg(1);
    // The injected element never materializes; the payload lands as escaped
    // text inside the value attribute.
    expect(xml).not.toContain("<x ");
    expect(xml).toContain("2026-06-01&quot; /&gt;&lt;x a=&quot;");
  });
});

describe("isNotFoundError", () => {
  it("recognizes a 404 however the SDK reports it", () => {
    expect(isNotFoundError({ status: 404 })).toBe(true);
    expect(isNotFoundError({ statusCode: 404 })).toBe(true);
    expect(isNotFoundError(new Error("request failed: 404"))).toBe(true);
  });

  it("does not mistake other failures for a missing row", () => {
    expect(isNotFoundError({ status: 403 })).toBe(false);
    expect(isNotFoundError({ status: 500 })).toBe(false);
    expect(isNotFoundError(new Error("network unreachable"))).toBe(false);
  });

  it("is false for non-error values rather than throwing", () => {
    expect(isNotFoundError(null)).toBe(false);
    expect(isNotFoundError(undefined)).toBe(false);
    expect(isNotFoundError("404")).toBe(false);
  });
});

describe("findActiveTaskByName (#221)", () => {
  const PROJECT = "11111111-1111-4111-8111-111111111111";
  const row = (name: string, state = 0) => ({
    ever_taskid: "22222222-2222-4222-8222-222222222222", _ever_project_value: PROJECT, ever_name: name, statecode: state,
  });

  it("asks the server for an active, case-folded match in that project", async () => {
    sdk.ListRecordsWithOrganization.mockResolvedValue(page([row("Code review")]));

    const found = await findActiveTaskByName(PROJECT, "  Code Review ");

    expect(found?.name).toBe("Code review");
    const args = sdk.ListRecordsWithOrganization.mock.calls[0];
    const filter = args.find((a: unknown) => typeof a === "string" && a.includes("tolower"));
    expect(filter).toBe(`_ever_project_value eq ${PROJECT} and statecode eq 0 and tolower(ever_name) eq 'code review'`);
  });

  it("doubles an apostrophe so a name cannot break out of the literal", async () => {
    sdk.ListRecordsWithOrganization.mockResolvedValue(page([]));

    await findActiveTaskByName(PROJECT, "x' or 'a'='a");

    const filter = sdk.ListRecordsWithOrganization.mock.calls[0].find((a: unknown) => typeof a === "string" && a.includes("tolower"));
    expect(filter).toContain("eq 'x'' or ''a''=''a'");
  });

  it("returns null when nothing matches, and never reads for a blank name", async () => {
    sdk.ListRecordsWithOrganization.mockResolvedValue(page([]));
    expect(await findActiveTaskByName(PROJECT, "Nope")).toBeNull();
    sdk.ListRecordsWithOrganization.mockClear();
    expect(await findActiveTaskByName(PROJECT, "   ")).toBeNull();
    expect(sdk.ListRecordsWithOrganization).not.toHaveBeenCalled();
  });
});
