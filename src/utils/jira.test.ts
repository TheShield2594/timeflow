import { describe, expect, it } from "vitest";
import { jiraBaseUrl, jiraTicketUrl } from "./jira";

const BASE = "https://example.atlassian.net";

describe("jiraTicketUrl", () => {
  it("links an issue key under the configured base", () => {
    expect(jiraTicketUrl("PROJ-123", BASE)).toBe("https://example.atlassian.net/browse/PROJ-123");
    expect(jiraTicketUrl("  proj_x2-7 ", BASE)).toBe("https://example.atlassian.net/browse/PROJ_X2-7");
  });

  it("leaves free text, paths and URLs alone", () => {
    for (const text of ["fix the thing", "PROJ-", "123", "A-1", "PROJ-1/../x", "PROJ-1 PROJ-2", "https://x.y/z", "<b>X-1</b>"]) {
      expect(jiraTicketUrl(text, BASE), text).toBeUndefined();
    }
  });

  it("links nothing without a base or a ticket", () => {
    expect(jiraTicketUrl("PROJ-1", undefined)).toBeUndefined();
    expect(jiraTicketUrl(undefined, BASE)).toBeUndefined();
  });
});

describe("jiraBaseUrl", () => {
  it("accepts https and drops a trailing slash", () => {
    expect(jiraBaseUrl("https://jira.example.com/")).toBe("https://jira.example.com");
    expect(jiraBaseUrl("https://example.com/jira/")).toBe("https://example.com/jira");
  });

  it("rejects anything that is not an https URL", () => {
    for (const bad of [undefined, "", "javascript:alert(1)", "http://jira.example.com", "not a url"]) {
      expect(jiraBaseUrl(bad as string | undefined), String(bad)).toBeUndefined();
    }
  });
});
