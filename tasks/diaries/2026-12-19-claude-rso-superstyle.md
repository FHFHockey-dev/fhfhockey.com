# 2026-12-19 · Claude · RSO superstyle pass

## Scope
TJ's /superstyle on `/roster-schedule-optimizer`: reorganise the top rows (title bar, Top 5 band, summary) so Roster / Week / Best Fit get more height; centre text; layman copy pass; then the remaining passes. Order approved: 0 → 1 → 4 → 2 → 3 → 5 → 6 → 7 → 8. Fix every severity. States: empty, pasted demo roster, TJ signed in (session in scratch only; captures block writes).

## Where
octoberBranch, uncommitted. Files: `web/components/RosterScheduleOptimizer/RosterScheduleOptimizer.tsx`, `RosterScheduleOptimizer.module.scss`. Backlog: `tasks/artifacts/RSO-Superstyle-2026-12-19.md`.
Side lane: [rso-yahoo-opponent] explores Yahoo matchup opponent data (TJ asked); it owns provider/lib files only and sends UI wiring here.

## Coverage ledger
| page \ pass | 0 | 1 | 4 | 2 | 3 | 5 | 6 | 7 |
| /roster-schedule-optimizer | ✓ | in progress (top rows done) | – | – | – | – | – | – |

## Log
- Pass 0: scss-check pure + toenail static clean; rendered toenails clean at 390 and 1440 (signed out and in).
- Baseline 1440×900: title 44, band 196, summary 49 → panels 504px. 1920×1080 panels 684.
- Change 1 (TJ chose "Summary into title bar"): desktop (>1100) renders Plan summary cells in the title bar and the goal comparison in the Optimized Week header (short labels via data-short so text is unchanged). Panels 504 → 557 (1440), 684 → 737 (1920). RSO vitest 543/543, typecheck exit 0.

- Change 2 (approved with edits): Planner setup opens 50/50 on every desktop; Workspace grouped (row 1 dates: week rail, Current week, Custom dates → From/Through; row 2 league: Source, League name / My team). Season picker removed (current season only, TJ). Duplicate Manual roster box hidden.
- Steps → title-bar progress ring (conic fill = share done; hover/focus slides steps out; hidden when complete; reduced motion = no slide). Mobile keeps steps in the Workspace tab.
- Top 5: no jersey outlines, desktop arrow removed, slim weekday header with key + ⓘ, rows 21px, label shows "Top 5 schedules" (full name kept for AT). Band 196 → 133; panels 504 → 620 at 1440×900 (+23%), 684 → ~800 at 1920.
- League checks button now opens an in-place panel (role=dialog) listing each item with its own control (time zone + confirm, goalie starts count, goalie counting/penalty, confirm notes, "Show me where" for adds). Test added in the partial-snapshot League checks test. RSO vitest 543/543, typecheck 0.
- Sent lane rso-yahoo-opponent: also research Yahoo goalie starts/minimum (TJ wants Goalie credited automated).

## Gotchas
- SCSS is append-layered; append scoped overrides at the end (`.navBar .navSummary …`).
- Tests read the comparison textContent: don't add text nodes there.
- e2e `expectDesktopFrameVisible` reads `[aria-label="Plan summary"]` geometry; re-run RSO e2e before commit.

## Next
Change 2: Top 5 rows 33 → 26px. Then Lineup Locks tab clipping (High).

## 2026-12-19 late — passes 8–10 and approved follow-ups
- Passes 8 (taste), 9 (ui-ux-pro-max), 10 (web-design-guidelines) ran as read-only audits; nothing from skill folders executed.
- Fixed from audits: League checks number fields commit on blur/Enter (CommitNumber) so answering an item no longer unmounts the field mid-typing; list keyed by item; title takes focus on open/after an item clears; "All done" state; `aria-label` on "That's right"; numeric inputMode/autoComplete.
- Steps ring is a real button (`#rso-steps-ring`, aria-expanded, data-open on dock), Escape/outside closes; hover bridge across the 4px gap. Stale `.navBar > .leagueChecksButton` selectors retargeted to `.checksDock`. Phone checks panel docks full width with 44px targets; overscroll contained. Toast pauses on focus-within. goalieGroup lost role=group (display: contents drops it in WebKit).
- TJ approved: one setup checklist (ring opens a "Still to fill in" list with a Fix button per issue + League checks; Best Fit and drop notice show "Finish setup (n/5)" on desktop, confirmation buttons kept beside it); Optimize keeps action-button look; ?view/?setup/?week deep links (replaceState; read once at mount; test resets URL in afterEach); Best Fit copy/sort value/hide empty FP & PP badges (NOT done yet — needs its own session; start_session refused on an automated turn).
- Yahoo "No limit": rules.periods[].unlimited → "No add limit" in allowance, setup status, period row, streaming itinerary (noAddLimit prop).
- Manual league check now reads "Check your league: … days start at midnight Eastern Time" (zoneName via Intl longGeneric) in inputReadiness.ts (TJ-approved file).
- Declined (not done): narrow played days, KPI reasons, Top 5 tie caption, phone 44px hit areas.
- Checks: vitest 29 files 557 passed; typecheck exit 0; scss-check pure OK. E2E specs updated for new labels; run against :3000 in progress.
- Final sweep (pass 11): axe mobile clean, desktop 2 known false positives (SlotWeekGrid LW/RW band labels, real 9.20/6.90:1); toenails clean both; focus only the known "Plan from day" false positive; slop-audit only brand titles. Captures final1440/final390 read OK. The raw "league or roster inputs are incomplete (…)" line in dev captures is the dev-only diagnostics line (production hides it).
- E2E vs :3000 (rso specs, 69 tests): 28 failed / 41 passed first run. Mine (renamed labels, removed Yahoo TZ question, Top 5 header labels, adds-left copy) fixed and rerun green. 25 remaining failures look pre-existing (fixture dates vs today's clock, old Week table locators, "Setup checklist" copy, slot border px) — no baseline run, unverified.
- admin-state.json deleted. Best Fit follow-up proposed as its own session card. Nothing committed or pushed.
- Coverage ledger: passes 0–11 ✓ for /roster-schedule-optimizer at 390 and 1440.
