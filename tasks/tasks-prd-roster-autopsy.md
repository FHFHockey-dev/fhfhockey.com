# Fantasy Front Office v1

Open Tools → Fantasy Front Office at `/roster-autopsy` in the local app. Existing manual workspaces open under the same account and browser storage key.

## Relevant Files

- `tasks/TASKS/prd-roster-autopsy.md` — October proposal; TJ’s approved December Fantasy Front Office scope controls v1.
- `web/components/RosterAutopsy/`, `web/lib/rosterAutopsy/`, `web/pages/roster-autopsy.tsx` — existing route, reviewed roster and account-scoped manual storage.
- `web/lib/frontOffice/`, `web/components/FrontOffice/` — shared evidence, departments and local handoffs.
- `web/components/TradeAnalyzer/` and `web/pages/roster-schedule-optimizer.tsx` — receiving workspaces.

## Product decisions

- Compass opens on the manager’s roster. The manager can choose a department immediately or follow a finding under Balanced, Win Now or Playoff Focus.
- Depth Chart distinguishes slot coverage from production. It uses actual scoring weights in points leagues and individual scored categories in categories leagues. Peer comparisons show the reviewed cohort and date. Only a complete comparable league supports a league rank.
- Waiver Scouting compares holding with a vacancy or named drop. Observed season and recent rates, conditional rate scenarios and sourced forecasts each carry their own interpretation. The manager can enter data locally or import a dated season report.
- Trade Planning evaluates each side of a one-for-one exchange. The offer shows marginal roster utility, position- and category-specific alternatives, sourced market context if supplied, and unknown manager preferences. A shortlist supports named replacements. League-wide scarcity requires a complete, comparable pool. An ownership bias can matter in negotiation without supplying an individual premium or acceptance probability.
- Playoff Planning compares scheduled games, usable starting opportunities, unused slots and displacement by round and across all entered rounds. RSO owns detailed day-by-day lineups and streaming. Trade Analyzer owns the editable offer and warns when an edit invalidates the original assessment.
- Weekly or unknown locks support schedule totals only. Missing scoring, comparable peer data, projections, market observations or waiver coverage are identified where they affect the decision. Live league sync, Last Week, Portfolio market valuation and multi-player offer generation are later work.

## Tasks

- [x] 1.0 Headquarters and shared inputs
  - [x] 1.1 Preserve existing manual rosters and support reviewed league rules, wire, peer and dated evidence input.
  - [x] 1.2 Integrate the active roster, compact peers, objective-aware Compass, navigation and focused opportunities.
- [x] 2.0 Depth Chart and evidence
  - [x] 2.1 Implement scoring, position contributions and scoped peer comparisons.
  - [x] 2.2 Verify points/categories, multi-position coverage and incomplete cohorts.
- [x] 3.0 Playoff Planning and RSO
  - [x] 3.1 Compare scheduled games, legal active games, round congestion and displacement.
  - [x] 3.2 Preserve the compared scenario into RSO and test receiving behavior.
- [x] 4.0 Trade Planning and Trade Analyzer
  - [x] 4.1 Discover and review one-for-one candidates, both sides’ outcomes and replacement alternatives with independent evidence labels.
  - [x] 4.2 Transfer the selected offer and evidence into Trade Analyzer and verify its editable preview.
- [x] 5.0 Waiver Scouting and acceptance
  - [x] 5.1 Compare vacancies and explicit drops across observed, conditional and supported forward evidence.
  - [x] 5.2 Exercise manual continuity, missing evidence, credible peers, scarcity, net playoff starts and both receiving tools.

## Local acceptance and Scout handoff

- A defense group can cover its slots, trail in goals and lead in hits and blocks. The whole roster offsets that goal deficit only if it meets or exceeds the same peers’ median over the same period.
- When the opposing manager can replace blocks on waivers, both teams’ apparent needs still show up. The waiver alternative, production above replacement and any market discrepancy remain visible alongside each team’s modeled benefit. Missing coverage or unknown willingness to trade stays explicit.
- In the playoff fixture, four extra scheduled games yield one extra usable start in the first round. A lost start in the second round reduces the overall net to zero.
- Local Chromium exercised manual entry and a named waiver comparison on desktop and mobile. A separate browser journey opened the selected exchange in Trade Analyzer, changed it and saw the assessment invalidated, then opened a playoff move in native RSO and exercised its streaming controls. Off-device requests were blocked.
- Across 14 focused Vitest files, 170 distinct checks passed for the new decisions, existing workspaces, both receivers and the RSO reader. Three Chromium journeys and the full web TypeScript check passed. ESLint reported zero errors and eight warnings in the existing RSO and header files.

The local implementation and acceptance evidence are ready for product review. Connected provider data and release qualification are separate follow-up work.
