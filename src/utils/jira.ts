/**
 * Jira ticket → link, for display only.
 *
 * Tickets are free text in Dataverse, so nothing here is trusted: a value is
 * linked only if it is shaped like an issue key, and only against a base URL
 * the deployer configured. Anything else stays plain text — an arbitrary
 * string must never become part of a URL.
 */

/** `PROJ-123`: letters first, then letters/digits/underscore, a hyphen, digits. */
const TICKET_KEY = /^[A-Z][A-Z0-9_]+-\d+$/;

/**
 * Build-time `VITE_JIRA_BASE_URL`, e.g. `https://example.atlassian.net`. Only
 * an https origin counts: a typo'd or hostile value can't produce a
 * `javascript:` link, and an unset one simply turns linking off.
 */
export function jiraBaseUrl(raw: string | undefined = import.meta.env.VITE_JIRA_BASE_URL): string | undefined {
  if (!raw) return undefined;
  try {
    const url = new URL(raw.trim());
    return url.protocol === "https:" ? url.origin + url.pathname.replace(/\/+$/, "") : undefined;
  } catch {
    return undefined;
  }
}

/** The issue's URL, or undefined when no base is configured or `ticket` isn't a key. */
export function jiraTicketUrl(
  ticket: string | undefined,
  base: string | undefined = jiraBaseUrl(),
): string | undefined {
  if (!base || !ticket) return undefined;
  const key = ticket.trim().toUpperCase();
  return TICKET_KEY.test(key) ? `${base}/browse/${key}` : undefined;
}
