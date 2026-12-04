# Server-side safety net for time entries

Spec for [#213](https://github.com/TheShield2594/timeflow/issues/213). **Not
built yet.** Both pieces are Dataverse solution components, which this repo
doesn't hold (the solution is exported by hand from Dev, see the RUNBOOK), so
they have to be made in Dev and exported with a release. Nothing here has been
run against an environment.

Why it exists: idle detection and the 12h auto-stop run in the browser. Close
the tab and nothing stops the timer; the open draft row (`ever_endtime` null)
waits until the app is next opened, which is how #193 produced a fabricated
12-hour entry.

## 1. Scheduled flow — close abandoned drafts

- **Trigger:** recurrence, hourly, in the TimeFlow solution; owned by a service
  principal, not a person.
- **Query:** `ever_timeentries` where `ever_endtime` is null and
  `ever_starttime` is more than 12h ago. Run as the service principal with a
  role that can read and write all users' entries; this is the one place the
  `eq-userid` row boundary is deliberately crossed, so scope the role to this
  table and this flow only.
- **Action:** set `ever_endtime = ever_starttime + 12h`,
  `ever_durationminutes = 720`, and set the marker below.
- **Same rule as the client** (`useTimerSafety`). The client also splits an
  entry at local midnight (`splitAtMidnights`); the flow doesn't know the user's
  time zone, so it must **not** split. A closed row that spans midnight is
  accepted as-is and the app splits it for display/reports the way it does for
  any imported row. Check that before relying on it.
- **Marker:** add a Yes/No column `ever_autostopped` (default No) so the app can
  say "auto-stopped while you were away". The app-side change (read the column,
  show it on the row) is a follow-up once the column exists; it is a schema
  change, so it goes through the same solution release.
- **Idempotent:** a row it has closed no longer matches the query, so a re-run
  or an overlap with the client's own auto-stop is harmless. If the client wins
  the race, the flow's update must be conditional on `ever_endtime` still being
  null.

## 2. Bounds on `ever_timeentries`

A client bug must not be able to store an impossible entry (#192 can today):

- `ever_endtime >= ever_starttime` when end is set
- `ever_durationminutes` between 0 and a ceiling (suggest 24h = 1440; the
  client's own cap is 12h per segment, so the server ceiling is a backstop, not
  the product rule)

A **business rule** only runs on forms and doesn't fire for Web API writes,
which is how this app writes. Use a **plug-in** (pre-validation, Create and
Update) or a synchronous **real-time workflow**-style check that throws, so the
write is refused with a message the app already surfaces as a failed save. The
plug-in is C# in the solution; it is the only part of this that needs a build
pipeline.

## Out of scope

Missing-time reminders by Teams or email. The flow could send them, but they run
against "describe, don't prescribe" (PRODUCT.md). If wanted, record the decision
in DECISIONS.md first.
