# 2026-12-19 · Claude · RSO Best Fit fix (superstyle pass 8 follow-up)

**Scope:** TJ-approved Best Fit fix from the RSO superstyle pass 8:
1. Reword the "no one marked available" status line.
2. Show the active sort's value on each card.
3. Hide an unknown FP figure and empty "PP–" badges.

**Where:** octoberBranch, uncommitted.
- web/components/RosterScheduleOptimizer/CandidateBrowser.tsx
- CandidateCard.tsx
- CandidateCard.test.tsx
- CandidateBrowser.presentation.test.tsx

No SCSS was changed. RosterScheduleOptimizer.tsx and its SCSS were not touched (another session owns them).

**State:**
- The copy now reads: "Showing all players: none are marked available in your league yet. Import Yahoo or use a card's ⋯ menu to mark them."
- A card with no plan shows "Starts N" (the upcoming-games count) under "By more starts", and always in a category league. Goalies show "Games N". The visible figure is aria-hidden because the sr-only "N upcoming games" line already carries it.
- Plan cards are unchanged: Net AGP for starts, Net Pts for points.
- An unknown projection renders nothing.
- With no PP unit, the line chip drops the PP badge, and its aria label no longer says "No power play".

**Checks:**
- `vitest related` on both sources: 8 files, 398/398 pass.
- `npm run typecheck`: exit 0.
- Before/after captures at 1440×900, headless, signed out, from :3000. They are in the side-session notes folder `bestfit-fix/`.

**Gotchas:**
- Signed out, the page shows "Add your roster…", so the reworded line and a known FP appear only in the tests, not in the captures.
- A player on no line still shows a lone "L–"/"D–" badge. This is out of scope and logged for TJ.

**Next:** TJ reviews. The parent flips the artifact row to Done. No commit yet.
