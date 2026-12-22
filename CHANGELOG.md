# Changelog

Notable changes to TimeFlow. Format loosely follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versioning is semver
against user-visible behaviour, as described in
[CONTRIBUTING](CONTRIBUTING.md#releases-and-tagging).

> **1.0.0 is the first tagged release** and is the build Prod runs. Every
> deploy after it gets its own tag, cut once Prod's import and UAT pass — see
> [CONTRIBUTING](CONTRIBUTING.md#releases-and-tagging).

---

## Unreleased

### Added

- The sidebar's *Timer* item shows the running timer's project dot and
  elapsed time on every page, and "Not saved" when a stop's save failed
  (#203).
- A calendar drag, resize or Shift + arrow nudge, and a Save in the entry
  sheet, now toast what changed with Undo, as delete and archive already did.
  An edit split at midnight gets a plain confirmation instead: undoing only
  its first half would count the after-midnight hours twice (#205).
- Single-key shortcuts can be turned off, from the shortcuts list. The timer
  chord and Shift + arrows keep working.
- The entry sheet says when the entry overlaps another one that day, without
  blocking the save, and a day total that counts overlapping time twice
  carries a quiet "… overlap" mark on the Timer, Timesheet and Calendar
  (#206).

### Accessibility

- An Outlook meeting underneath a logged entry comes to the front when it takes
  keyboard focus, and the Timesheet scrolls a focused row clear of the action
  bar.
- *Log* and *Hide* on short Outlook meetings are at least 24px each way. Under
  an hour, *Hide* appears on hover or focus.
- Search placeholders, the times on calendar blocks, logged meetings and the
  "untracked" labels meet 4.5:1 in both themes.
- The highlighted option in a dropdown has a visible ring.
- Zoomed in to 400%, every page reads by scrolling one way. In windows of 860px
  and under the sidebar folds behind a *Menu* button, which carries the running
  timer, and the action bar sits at the end of the page instead of floating.
- The average label on Reports is readable where it crosses a bar.
- Search results are announced on Timesheet, Projects and Team, and a Timesheet
  search with no matches says so rather than "Nothing logged in this range".

### Fixed

- Timer and Timesheet rows were indented and too tall: the hidden *Continue*
  button was taking up space in them.

Six defects from the [2026-11-20 review](docs/reviews/2026-11-20-full-review.md),
each of which lost time, changed a duration, or left a control dead:

- Splitting an overnight entry at midnight while *editing* it (or from the stop
  sheet) kept only the after-midnight half. The first half now stays on the
  entry and the second is created beside it.
- "Fill it" inside the Timesheet's edit sheet reopened the form still holding
  the edited entry, so Save filed a duplicate. It opens blank on the gap.
- Moving a calendar entry shorter than 15 minutes, by drag or Shift + arrows,
  lengthened it to 15. A move keeps the entry's real length.
- Holding Ctrl/Cmd + . started and stopped the timer on every key repeat,
  filing a 0-minute entry each time; and a second stop arriving while the
  first was still saving could create the entry twice.
- Gaps on the timer screen's day bar ignored mouse clicks (the keyboard
  worked).
- The Calendar searched 8 AM–6 PM for untracked gaps regardless of the user's
  working hours, disagreeing with the Timer and Timesheet.
- Reports summed its totals, its comparison with the period before, and its
  CSV export from whatever had loaded so far — permanently short if the load
  failed. It now waits for the period to load, says so if it didn't, and
  offers Try again (#187).
- The Timesheet's running row showed 0m for a timer started before midnight,
  and was an hour out on a DST day (#186).
- An Outlook meeting on the Calendar was unreadable where it overlapped an
  untracked gap, and its *Log* / *Hide* controls could be clipped (#189).
- Projects listed only a project's first five tasks, with no way to reach the
  rest. "Show N more tasks" now reveals them (#190).
- A timer whose draft row was written but whose response was lost left that
  row open after Stop; on the next load it came back as a timer started
  hours earlier, and the 12-hour safety net saved it as a 720-minute entry.
  Stop now tries to delete the session's own leftover draft (best effort: if
  that lookup or delete fails, the draft stays as before), and the reload-time
  adoption of a draft compares start times as instants (#193).

---

## 1.0.0 — 2026-10-20

### Added

- Timer with keyboard shortcut, persistence across refresh, and multi-tab sync.
- Timesheet: day-grouped entries, search, project filter, manual entry, delete
  with undo.
- Week calendar: 24-hour grid with overlap layout, drag to create, resize and
  reschedule (Shift+arrows by keyboard), the running session drawn live, and
  untracked gaps surfaced as one-click log targets.
- The week's shape under the timer: a ring of hours tracked against an editable
  weekly target, a day-by-day bar, one sentence saying whether the target is
  still reachable with the days left, and a one-click restart of the last thing
  worked on.
- Reports: this week / last week / month / quarter, each with the period's
  total against the period before it, a bar chart with the average drawn
  across it, a **Where it went** project breakdown whose percentages are
  allocated to sum to 100, and **Top tasks**. A period with nothing in it
  offers the narrowest one that does have data rather than dead-ending.
- Projects and tasks management with archive/restore and delete-with-undo.
- CSV export with billing-style rounding, Jira ticket and ratio columns.
- Manager **Team** view built on Dataverse hierarchy security, with its own CSV
  export.
- Outlook meeting overlay with log-from-meeting, three-state visibility and
  per-subject muting.
- Focus mode (Pomodoro) layered on the timer, with a daily block count.
- Idle detection and a 12-hour auto-stop safety net (client-side — see the
  README).
- Light and dark themes; reduced-motion support.
- Dataverse backend via the `@microsoft/power-apps` SDK, with a localStorage
  mock for local development.
- Production telemetry: error-boundary catches, both data-isolation canaries,
  truncated Dataverse loads and a failed bootstrap task load now reach a sink
  (Application Insights or any JSON webhook) instead of dying in the affected
  user's console. Optional — unconfigured, the app behaves exactly as before
  ([#111](https://github.com/TheShield2594/timeflow/issues/111)).
- An offline banner. Nothing is disabled: a save attempted during an outage
  still goes through the retry path
  ([#97](https://github.com/TheShield2594/timeflow/issues/97)).

### Changed

- The app now follows the Everence brand guide. Type is set in Verdana, the
  guide's face for digital use, instead of Instrument Sans. The accent is
  Everence Forest in light mode and Lime in dark. The canvas is the brand's
  Warm Gray 1. The sidebar shows the whole Everence brandmark, reversed in
  dark mode, with "TimeFlow" as its own line beneath it, rather than the
  cropped emblem beside our own wordmark.
- **The 2026-09 redesign.** The app was rebuilt on one design system — one
  typeface, one accent, an 8pt grid, ten type steps, two text colours per
  theme, and no shadow on content. Three of its rules are asserted by
  `src/styles.contrast.test.ts` and fail the build rather than a review. The
  brief and every deviation from it are in
  [docs/design/2026-09-redesign-handoff.md](docs/design/2026-09-redesign-handoff.md).
- Three things went with it, each replaced by something that says the same
  thing once. The **Overview** page: its content is the lower half of the timer
  screen. The three-card **KPI strip** and the day-streak counter beside it:
  the week rail answers the only question the strip was ever asked — am I going
  to make it — and a streak gamifies compliance in a billing app, where the
  target is a plan and not a rule somebody is marked against. And the **Project
  × Period matrix** ([#150](https://github.com/TheShield2594/timeflow/issues/150)),
  taking Reports' all-time range with it; the four presets above are what
  Reports offers now.
- Dates read month-first and clocks read 12-hour — `8 September` and `17:30`
  are not what a US-based company reads
  ([#152](https://github.com/TheShield2594/timeflow/issues/152)). The 24-hour
  form survives only as the value `<input type="time">` takes.
- Pages read their data from a context rather than from props, which is what
  let the entry sheet grow a `Date` row and the calendar keep its geometry.

### Fixed

- The entry sheet no longer claims the ratio and Jira ticket are "inherited"
  from the project. Nothing ever copied them in, so entries exported with
  blank billing columns under a note saying otherwise. The note now asks for
  them per entry.
- The Timesheet's Export CSV bills under the same rounding rule as Reports,
  and shows the rule beside the button. It used to export exact minutes while
  Reports rounded, so one range could come out as two different totals.
- The Timesheet lists a weekday with nothing logged as one full working-day
  gap with **Fill it**, once the range has anything in it. A forgotten day
  used to be the one day the page didn't show.
- The idle prompt and the 12h auto-stop sheet can only be closed by one of
  their own answers. Esc or a stray click on the backdrop used to answer
  "Keep all of it" and "It was right".
- Esc on a stop sheet holding a correction no longer closes it with a "Saved"
  toast while dropping the correction. Esc in the new-task field backs out of
  the field without closing the sheet.
- Undo on a toast is readable in light mode. The toast is dark in both themes
  but borrowed the light accent, which sat at about 2.3:1 on it. It now has
  its own tokens (`--toast-accent`, `--on-toast`, `--toast-warn`), and the
  contrast test covers them.
- After a delete, keyboard focus lands on the toast's Undo instead of being
  lost with the deleted row. A toast never takes focus from anywhere real.
  The toast names the entry it deleted.
- Segmented controls are announced as radio groups and move with the arrow
  keys. They said `tablist`, which promised a keyboard pattern they didn't
  have.
- Controls drawn under 44px (row pills, segments, the calendar's chips,
  swatches, the task delete) get a 44px hit band above and below, with no
  visual change.
- Team rows list each day's hours for screen readers; they were only in a
  `title=`. The week rail's list reads "Tuesday" and "Thursday" rather than
  "T" twice. Swatches are announced by palette name, not hex. "Outlook not
  connected" carries its explanation for keyboard and screen-reader users.
- The failed-save toast names the button that retries ("Retry save") rather
  than "Stop". The Timesheet header reads "6h this week" or a date span, not
  "6h in custom".
- Every duration in a grouped list sits on the same right edge again. The
  separator between rows is inset to the text origin, and it got there by
  insetting the row — but the row is also `width: 100%`, so the margin made it
  *wider* than the card rather than narrower: each row after the first sat
  23px right of the one above it and hung its number past the card's padding.
  Reports' top tasks, the Timesheet, the Timer's entry list and the Projects
  rows were all reading as ragged and half-clipped. The separator is drawn as
  an overlay now, so the inset costs the row nothing.
- A Timesheet day's total lines up with the durations it totals. The day
  header padded to 2px over a card that pads to 18px, which put three
  different right edges on one screen.
- The Team page's "n missing" badge stays inside the member's column. It
  shares a flex row with their name and nothing stopped it shrinking, so a
  long name squeezed the badge until its label wrapped and the second line
  fell out of the pill into Monday's bar. The name gives way now — it is the
  one of the two that can lose characters and still be read.
Findings from the [2026-08-12 application review](docs/reviews/2026-08-12-multi-agent-review.md):

- Calendar drag/resize/nudge no longer corrupts durations on DST days — they
  are derived from instants, not clock readings
  ([#87](https://github.com/TheShield2594/timeflow/issues/87)).
- A zero-duration entry no longer marks the rest of the day as tracked
  ([#92](https://github.com/TheShield2594/timeflow/issues/92)).
- Backgrounding the tab no longer counts as idle time
  ([#98](https://github.com/TheShield2594/timeflow/issues/98)).
- Every record id interpolated into an OData `$filter` is validated
  ([#108](https://github.com/TheShield2594/timeflow/issues/108)).
- Projects and tasks are indexed by id instead of scanned per row
  ([#96](https://github.com/TheShield2594/timeflow/issues/96)).
- Reports matrix columns now add up to the totals printed under them, and rows
  to the totals beside them, instead of each cell rounding on its own
  ([#93](https://github.com/TheShield2594/timeflow/issues/93)).
- The By Project breakdown sums to 100%, not 99%
  ([#113](https://github.com/TheShield2594/timeflow/issues/113)).
- A double-click on Start no longer strands an open draft row that comes back
  as a phantom running timer on the next reload
  ([#94](https://github.com/TheShield2594/timeflow/issues/94)).
- Escape or a stray backdrop click no longer throws away a filled-in entry or
  project form without asking
  ([#104](https://github.com/TheShield2594/timeflow/issues/104)).
- "Discard session" on the idle prompt is undoable — the toast offers Restore,
  which re-opens the session on its original start time
  ([#105](https://github.com/TheShield2594/timeflow/issues/105)).
- Dropped connections, 502s and 504s are retried. Only 429 and 503 counted as
  transient before, so the most common real-world failure — a connection that
  drops, carrying no status code at all — was thrown through on the first
  attempt. Creates are deliberately excluded from the new class: a POST that
  landed and lost its response would be written twice, and a duplicated time
  entry is a wrong number on an invoice
  ([#97](https://github.com/TheShield2594/timeflow/issues/97)).
- A render crash on one page no longer blanks the whole app, including the
  running timer. The error boundary moved above `useAppBootstrap` and `useTheme`
  (which could previously throw straight past it to a white screen), each page
  got its own, and the screen leads with a plain sentence instead of a raw
  exception message ([#111](https://github.com/TheShield2594/timeflow/issues/111)).
- A failed bootstrap task load says so. It was swallowed to `console.error`,
  leaving task names blank across the timesheet, calendar, reports and CSV
  export with no signal at all
  ([#111](https://github.com/TheShield2594/timeflow/issues/111)).
- A skewed clock no longer renders the elapsed timer as `-1:-1:-5`. `padStart`
  never widens a `-1`, so a restored draft whose start time was a few seconds
  ahead of the client leaked the sign through unpadded; every duration
  formatter clamps its input now
  ([#114](https://github.com/TheShield2594/timeflow/issues/114)).
- `mapEntry` no longer splits `ever_date` on `"T"` unconditionally. If the
  column is ever configured as DateTime rather than DateOnly, the prefix is a
  UTC date and every entry west of UTC would land a day early; that case is
  read as an instant, converted on the local clock, and reported
  ([#114](https://github.com/TheShield2594/timeflow/issues/114)).
- A malformed Dataverse row no longer yields a record whose `id` is
  `undefined` typed as `string` — the Team page called `mapEntry` directly,
  with no guard, and the first `id.startsWith(...)` threw
  ([#114](https://github.com/TheShield2594/timeflow/issues/114)).
- The Team read pages, retries and reports truncation like every other read.
  It was a single un-paged request that would have truncated silently at 5,000
  rows, and turned a transient 429 into a hard error
  ([#115](https://github.com/TheShield2594/timeflow/issues/115)).
- A partial Dataverse load reaches the user reliably. The warning went through
  a module-global handler the app registered on mount — last-writer-wins, and
  not guaranteed to be set during bootstrap, which is when the first and
  widest read happens. Reads return it now
  ([#115](https://github.com/TheShield2594/timeflow/issues/115)).
- The Team page no longer renders "hierarchy security isn't handing me my
  reports' rows" and "my reports logged nothing" as the same table of zeroes.
  The two lookups behind the page fail independently — the Manager field
  supplies the names, hierarchy security supplies the entries — so a week with
  names and no rows now says which one is missing, on the page and as a
  `team_no_report_rows` telemetry event.
- The setup docs had the hierarchy-security table list backwards. It is an
  *exclusion* list — every table is included by default — so the instruction to
  "include `ever_timeentries`" read as "uncheck everything else", which is a
  change per table and fails the platform's 1,000-operation change set limit
  (`0x80060888`). README, RUNBOOK §5.6 and the §6 checklist now say to leave the
  list alone, and §6 carries the error and its workaround.
- A user whose own **Manager** field points at their own profile is no longer
  counted as their own direct report. That is the shape "set yourself as the
  manager" takes when the field is edited on the manager instead of on each
  report, and it opened a Team page whose only member was the person reading it
  ([#131](https://github.com/TheShield2594/timeflow/issues/131)).
- An entry can be re-dated from the sheet that edits it, so a day logged
  against the wrong date is correctable from the Timesheet rather than only by
  dragging the block on the Calendar. The day bar and the untracked-gap line
  recompute from the edited date; a date outside the loaded range draws no day
  bar rather than an empty one
  ([#151](https://github.com/TheShield2594/timeflow/issues/151)).
- A task creation that fails hands the typed name back to the field instead of
  clearing it and leaving a toast — on the Projects page and in the entry
  sheet's inline "New task…" alike. The field still clears *before* the write,
  which is what stops Enter-then-blur filing the same name twice
  ([#153](https://github.com/TheShield2594/timeflow/issues/153)).
- The working-hours window is held to 00:00–23:59 — the range its own settings
  fields can express. A day stored as ending at 24:00 rendered as an empty
  field, read back as zero, and reset the whole window to the 18:00 default on
  save, without saying so. That window is what decides whether a day is
  reported complete, so it resetting quietly is the failure the setting exists
  to prevent (raised in review of
  [#154](https://github.com/TheShield2594/timeflow/pull/154)).
- A failed direct-reports probe reports itself. The Team page vanishing for
  every manager in an environment has exactly one other symptom — an absent nav
  item — and the missing privilege behind it was only ever logged to the
  affected user's console.
- The entry sheet is legible over a full calendar. Its 72% material let the
  blocks behind it read as text — a sheet is looked *through*, unlike the
  floating action bar the token was tuned for, and the blur that was meant to
  cover the difference is the first thing a locked-down host drops. Sheets now
  take a 96% material of their own.
- The time fields show the whole time. At 88px "04:00 PM" lost its meridiem
  behind the browser's picker glyph, so a sheet opened to check an afternoon
  entry couldn't answer whether it was one.
- The `Billed to` row names its fields the way the rest of the company does:
  **Ratio** and **Jira Ticket**, matching the Dataverse columns and the CSV
  headers, instead of `Account` and `Ticket`. The ratio is still an account
  identifier and still never a multiplier
  ([#71](https://github.com/TheShield2594/timeflow/issues/71)); only the words
  on screen changed, on the project sheet as well as the entry sheet.

### Accessibility

- `--text-faint` now meets WCAG AA on every surface in both themes. It carried
  the calendar's hour labels, the Project × Period column headers, "No matches"
  and "No data for this period" at 2.46:1; decoration keeps the old value under
  a separate `--text-decor`
  ([#88](https://github.com/TheShield2594/timeflow/issues/88)).
- The Project × Period matrix was made a navigable table — scoped headers, the
  project name as a row header, a caption, and each cell's exact duration in
  its accessible name instead of a hover-only `title`. The redesign has since
  removed the matrix (see **Changed**); the rest of the round stands. The same round moved the
  calendar's keyboard-reschedule instructions, the CSV rounding note, the
  focus-mode summary, what Archive does and why Continue is disabled onto
  affordances a keyboard can reach
  ([#106](https://github.com/TheShield2594/timeflow/issues/106)).
- `--warn` is a real token, defined per theme. Five rules referenced it as
  `var(--warn, #b45309)` while nothing defined it, so all five resolved to the
  literal in both themes — 3.25:1 on the dark surface, and carried by exactly
  the text a manager scans for ("3 missing days"). The inline fallbacks are gone
  so the next missing definition fails visibly
  ([#101](https://github.com/TheShield2594/timeflow/issues/101)).
- Token hygiene in the same round: dropped `--accent`/`--accent-hover`, which
  were defined and referenced nowhere while the real accent lived elsewhere;
  stopped re-hardcoding `--sidebar-active-text`; gave `.entry-row__task` and
  `.timesheet__load-more` the CSS rules their markup had always assumed; and
  replaced seven scattered default-project-colour literals (six of them an
  indigo that isn't in the Everence palette) with one `DEFAULT_PROJECT_COLOR`
  — a neutral that clears 3:1 in both themes, so a project with no colour set
  reads as exactly that
  ([#101](https://github.com/TheShield2594/timeflow/issues/101)).

### Performance

- A running timer no longer re-renders every page once a second — the elapsed
  and focus clocks tick inside the timer bar, page components are memoized, and
  calendar drags only re-render when the pointer crosses a slot
  ([#95](https://github.com/TheShield2594/timeflow/issues/95)).
- Widening the date range reads only the newly-uncovered span instead of the
  whole thing. Reports' "All time" resolves to 1970→9999, which meant
  re-reading up to 100,000 rows and discarding the 90 days already in hand;
  switching back re-read the narrow window from scratch. Narrowing back inside
  what's held now issues no request at all
  ([#115](https://github.com/TheShield2594/timeflow/issues/115)).
- The initial JS download is less than half what it was: 541.44 kB (133.15 kB
  gzipped) to 225.44 kB (79.40 kB). Calendar, Reports, Projects and Team are
  code-split behind the skeletons that already existed
  ([#116](https://github.com/TheShield2594/timeflow/issues/116)).

### Security

- Cleared 15 npm advisories in dev tooling and added Dependabot so new ones
  don't pile up ([#107](https://github.com/TheShield2594/timeflow/issues/107)).
- The Team read has an isolation assertion of its own. `hasForeignUserEntries()`
  only ever covered the personal path; `findUnexpectedOwners()` now flags any
  owner who is neither the caller nor a direct report. It logs rather than
  blocks, and warns rather than alarms, because indirect reports trip it
  legitimately at hierarchy depth > 1
  ([#91](https://github.com/TheShield2594/timeflow/issues/91)).

### Documentation

- Added an [operations runbook](docs/RUNBOOK.md): deploy, rollback, Dataverse
  backup/restore, first-line support triage, and the environment admin
  checklist ([#112](https://github.com/TheShield2594/timeflow/issues/112)).
- Added this changelog, [CONTRIBUTING](CONTRIBUTING.md) and a release/tagging
  process.
- Added [`docs/DECISIONS.md`](docs/DECISIONS.md) for settled and open decisions.
- Added a [data-isolation UAT sign-off checklist](docs/UAT-DATA-ISOLATION.md),
  including the unfiltered devtools read that tests the Dataverse boundary
  itself rather than the app's own filtering, and made the README's role table a
  release gate re-verified after every solution import rather than a one-time
  setup note ([#91](https://github.com/TheShield2594/timeflow/issues/91)).
- Reconstructed what could be recovered of the
  [July design-review register](docs/reviews/design-review-register.md), and
  adopted `P0`/`P1`/`P2` issue labels so commits and the tracker share one
  vocabulary ([#109](https://github.com/TheShield2594/timeflow/issues/109)).
- Retired `Brandon To Do.md`; its live items are now
  [#129](https://github.com/TheShield2594/timeflow/issues/129),
  [#130](https://github.com/TheShield2594/timeflow/issues/130) and
  [#131](https://github.com/TheShield2594/timeflow/issues/131)
  ([#110](https://github.com/TheShield2594/timeflow/issues/110)).
- Corrected README drift: the project-structure tree, missing features in the
  feature table, the client-side caveat on the 12-hour auto-stop, the hardcoded
  working-hours window, and the security model described in
  `dataverseService.ts`'s header comment.
- Added [runbook §7](docs/RUNBOOK.md#7-joiners-movers-and-leavers) — joiners,
  movers and leavers. The Manager field on a Power Apps user profile is what
  the Team page reads, the M365/Entra org chart does not sync into it, and
  nothing raises an error when it's blank: the manager's Team view is simply
  one person short. The section carries the per-hire checklist and a
  reconciliation recipe for catching the hires it misses
  ([#131](https://github.com/TheShield2594/timeflow/issues/131)).
- Documented how to regenerate `src/generated/` after a Dataverse schema
  change — `npm run pac:regen`, where before it was an undocumented side
  effect of running the CLI by hand
  ([#116](https://github.com/TheShield2594/timeflow/issues/116)).

### Internal

- TypeScript is held below 6.1 until the linter can follow it. The weekly
  TypeScript 7 bump ([#147](https://github.com/TheShield2594/timeflow/pull/147))
  fails `npm ci` with ERESOLVE: every published `typescript-eslint` still peers
  at `>=4.8.4 <6.1.0`, and that range is the parser naming the compiler APIs it
  reads, not bookkeeping to override. Dependabot now groups `typescript` with
  the lint toolchain so the two cross a major in one PR, and ignores `>= 6.1`
  until then ([#161](https://github.com/TheShield2594/timeflow/issues/161)).
  The compiler itself is unchanged at 5.9.3.
- ESLint 10, with `eslint-plugin-react-hooks` moved to 7.1.1 in the same
  change. Bumping ESLint alone failed `npm ci` outright: the v5 plugin's peer
  range stopped at ESLint 9, so the two had to move together. The lint config
  now names the two hook rules instead of spreading the plugin's
  `recommended` — through v5 that preset *was* those two rules, but from v6 it
  also carries the React Compiler ruleset, which would have turned a
  dependency bump into 18 errors in untouched code. Whether to adopt those
  rules is [#156](https://github.com/TheShield2594/timeflow/issues/156). The
  Node floor rose to `^20.19.0 || ^22.13.0 || >=24` to match ESLint 10's own.
- The pages read their data from a context instead of nineteen pass-through
  props on `PageRouter`, and `CalendarPage` is down from 1,843 lines to 1,288:
  the drag gestures, the grid cursor and the Outlook overlay are hooks with
  tests of their own, and the week-layout maths joined the rest of the
  calendar geometry ([#115](https://github.com/TheShield2594/timeflow/issues/115)).
- `npm run build` fails if the web font or the logo stops inlining as base64.
  They sit a few hundred bytes under Vite's `assetsInlineLimit`, and an
  external asset URL 404s under the Power Apps host — so crossing that line
  would have broken production with no other warning
  ([#116](https://github.com/TheShield2594/timeflow/issues/116)).
- Coverage thresholds are enforced. The reporters were configured without
  them, so coverage could have fallen to zero with CI still green
  ([#114](https://github.com/TheShield2594/timeflow/issues/114)).
- Thirteen test files replaced `userService` wholesale, leaving every other
  export undefined; in `CalendarPage.test.tsx` that meant the Outlook load
  path threw, the hook caught it into an error state, and the tests passed
  while asserting less than they appeared to
  ([#114](https://github.com/TheShield2594/timeflow/issues/114)).
- Removed dead code: `batchCreateTimeEntries`, the `DailyReport` and
  `ProjectReport` types, `DEFAULT_RANGE`, `TimeEntry.tags`, and the legacy
  `.bar-chart` styles the SVG chart superseded
  ([#114](https://github.com/TheShield2594/timeflow/issues/114)).
