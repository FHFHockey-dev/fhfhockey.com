# RSO league settings saved to the account — commit-time steps (parked)

The Chef's rule (2026-12-06): the migration stays out of `supabase/migrations` until TJ OKs the commit. It then lands
in one commit with its register row and every count pin. It travels into a release candidate only as that unit.

**Committed 2026-12-06:** `649a83d78` (route, hook, lib, tests) and `497a63540` (migration in `supabase/migrations/`,
row 204, pins). The production apply packet is in `apply-packet/APPLY.md`.

Files here:
- `migration-authority-row-204.json`: append it to `tasks/TASKS/repository-audit-remediation/migration-authority.json`.
  Recompute `order` and the counts first if other lanes added or flipped rows.
- `REHEARSAL.txt`: the throwaway PostgreSQL 17 rehearsal receipt (REHEARSAL OK).
- `component-wiring.diff`: the UI wiring, handed to the superstyle run. This lane does not apply it.

Pins the extra row implies. All four passed together in a `git archive HEAD` export: supportedBaselineMigration 21/21.
- `web/lib/supabase/supportedBaselineMigration.test.ts`: `toHaveLength(203)` → 204, in two places (rows, Set).
- Same file: pending `toHaveLength(24)` → 25.
- `tasks/TASKS/super-goal/super-goal-final-summary.md`: "(203 source-authorized records; …)" → 204.

At commit time:
1. Run `git status` on the register, the test and the summary. Stop unless all three are clean.
2. Commit outside Thu 13:00–17:00Z and Fri 13:00–16:30Z. Use explicit pathspecs, on octoberBranch. Never push.
