# RSO superstyle backlog (2026-12-19)

| page | element (file) | finding and suggested fix | Medium/Low/Done | pass |
|---|---|---|---|---|
| /roster-schedule-optimizer | summary row (RosterScheduleOptimizer.tsx/.scss) | ~~Summary tiles take a 49px row above the panels~~ → moved into title bar; comparison into week header | Done | 1 |
| /roster-schedule-optimizer | Top 5 rows (TeamScheduleContext.module.scss) | Rows 33px tall with mostly empty day bars; tighten to ~26px | Medium | 1 |
| /roster-schedule-optimizer | Planner setup › Lineup Locks (RosterScheduleOptimizer.module.scss `.plannerSetup` contain: size) | "Add confirmed lock" button clipped at the band's bottom edge | High | 1 |
| /roster-schedule-optimizer | Opponent summary cell | Always "—"; data lane rso-yahoo-opponent exploring Yahoo matchup data | Other lane | 1 |
| /roster-schedule-optimizer | Roster columns "AGP DUST", Top 5 "GP / OFF / Score", Best Fit "FP L5 PPP L3 PP2" | Jargon for non-experts. TJ 12-19 declined the renames (kept AGP/DUST/GP/OFF/Score/FP/L5/PP labels) | Declined | 4 |
| /roster-schedule-optimizer | "No drop suggested" warning (roster) | ~~Repeats "league or roster inputs are incomplete (…)" in dev-speak~~ Plain lines per note; raw text dev-only | Done | 4 |
| /roster-schedule-optimizer | Goalie summary, card date labels, plan-totals note, acquisition prompts | ~~Dev-speak / ISO dates~~ rewritten in plain words; goalie breakdown dev-only | Done | 4 |
| /roster-schedule-optimizer | 1101px desktop breakpoint written 43x in RosterScheduleOptimizer.module.scss | Name it once (module var) when the file owner next tidies | Low (logged) | 2 |
| /roster-schedule-optimizer | Optimized Week grid (RosterScheduleOptimizer.module.scss) | Narrow already-played day columns so live days get width | Declined (TJ 12-19) | 8 |
| /roster-schedule-optimizer | Title-bar KPIs | Show a reason ("Needs scoring") instead of bare "–"; one summary line per mode | Declined (TJ 12-19) | 8 |
| /roster-schedule-optimizer | Top 5 (TeamScheduleContext) | Tie caption + shared ranks when scores tie | Declined (TJ 12-19) | 8 |
| /roster-schedule-optimizer | Phone controls ≤640px | 26–34px tap targets; invisible ::after hit areas to ~44px | Declined (TJ 12-19) | 9 |
| /roster-schedule-optimizer | Best Fit (CandidateBrowser/CandidateCard) | Reword "No one is marked available yet"; show active sort value; hide empty FP/PP badges | Done (CandidateBrowser/CandidateCard, 12-19) | 8 |
| /roster-schedule-optimizer | Stepper 11px date line / summary labels | 11px text carries info on phones | Low, logged | 9 |
