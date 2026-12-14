# Thursday: marking K1's migration-authority rows applied (steps 2–4, and step 5, the follow-up)

**Owner: K1** (Chef's assignment, Dec 6). Each lane marks its own rows at its own install: FORGE its capture row on Friday, alias its 12.2 row at its P1. Each recomputes every count from the file, never from a remembered number.

| Step | Row (order at 9910eaa4) | Version | sha256 |
|---|---|---|---|
| 2 | 188 | `20261201150000` | `d87f1e90` |
| 3 | 201 | `20261207100000` | `63d4578c` |
| 4 | 200 | `20261207090000` | `b203457d` |

**Order:** the file orders rows by version, so step 4's row (200) comes before step 3's (201). The real apply order is step 2, then step 3, then step 4, and the apply forms enforce it.

## Three files, one check

`web/lib/supabase/supportedBaselineMigration.test.ts` checks two things that depend on the rows:
- **Its own five pins:** the total, the set size, and the applied, unknown and pending counts.
- **One sentence in `tasks/TASKS/super-goal/super-goal-final-summary.md`** (line 985 today): "Current canonical migration authority: … (N source-authorized records; A applied by exact Production-ledger receipt; U deployment state unknown)." The test computes N, A and U from the authority file.

So every flip changes three files: the authority file, the test and the summary.

## When

Mark a row applied only after **both** of these:
- that step's apply form has succeeded;
- its `MIG-VERIFY-STEP<n>.sql` read is VERIFIED (`check_mig_verify.py` exit 0).

A step whose form errored, or whose read says DIFFERS, stays `pending`.

## How (from `/Users/tim/Code/fhfhockey.com` on octoberBranch; never set GIT_DIR)

1. **Check that nobody else has an uncommitted edit to the three files.** This must print nothing:
   ```bash
   git status --short -- tasks/TASKS/repository-audit-remediation/migration-authority.json tasks/TASKS/super-goal/super-goal-final-summary.md web/lib/supabase/supportedBaselineMigration.test.ts
   ```
   If it prints anything, stop and ask Chef. A pathspec commit would sweep another lane's edit in with K1's.
2. **Mark each passed step**, in apply order. Times are UTC, ISO-8601, ending in `Z`. The receipt is the path where Chef records that step's verify result.
   ```bash
   python3 -I ~/fhfh-release-evidence-20261204/k1/prestage/authority-flip/flip_authority.py --repo . --step <n> --applied-at <time> --verify-at <time> --receipt <path>
   ```
   - **It refuses, writing nothing, if:**
     - the row is not `pending`, or its sha differs;
     - the authority file would not re-serialise byte for byte;
     - a pin line in the test, or the summary sentence, is not found exactly once.
   - **On success it:**
     - sets `deploymentState` to `applied`;
     - writes `stateEvidence`: the form, the times, the VERIFIED read and the receipt;
     - rewrites the five test pins and the summary sentence's three numbers, all counted from the authority file.
   - `--dry-run` prints the change and writes nothing.
3. **Run the full test after each flip:**
   ```bash
   cd web && npm test -- --run lib/supabase/supportedBaselineMigration.test.ts
   ```
4. **Commit the three files (plus the follow-up file after step 5).** No push, and no attribution line.
   ```bash
   git commit -m "Record K1 A-R0 steps 2-4 applied in the migration authority" -- tasks/TASKS/repository-audit-remediation/migration-authority.json tasks/TASKS/super-goal/super-goal-final-summary.md web/lib/supabase/supportedBaselineMigration.test.ts
   ```
   - Make one commit after step 5, with TJ's yes, adding the migration file to the pathspec (see Step 5 below). If the follow-up stops, commit after step 4 with the three files.
   - If a step stops partway, commit the rows already marked, naming the steps in the message.

## Step 5: the follow-up `20261212090000` (K-41, Chef's decision Dec 8)

The follow-up has no row and no file in the repository. After its APPLY is VERIFIED on Thursday, one call adds both, then marks the row applied:

```bash
python3 -I ~/fhfh-release-evidence-20261204/k1/prestage/authority-flip/flip_authority.py --repo . --step 5 \
  --add-from ~/fhfh-release-evidence-20261204/k1/prestage/followup-v5/DRAFT-AUTHORITY-ROW.json \
  --source ~/fhfh-release-evidence-20261204/k1/prestage/followup-v5/20261212090000_rankings_k1_input_check_rules.sql \
  --applied-at <time> --verify-at <time> --receipt <path>
```

- **It refuses, writing nothing, if:** `--add-from`/`--source` come without step 5; the source's sha256 is not `5ce6ae74`; the draft is not the pending row for that path and sha; the row is already in the file; or a different file sits at the path.
- **On success it:** copies the file (byte-equal to what APPLY ran); inserts the row in version order and renumbers `order` to 1..n, as the test requires; marks it applied with the evidence (APPLY-FOLLOWUP `9d762e68`, MIG-VERIFY-FOLLOWUP `5bd9168d`, `check_followup_verify.py`); and recomputes the pins and summary.
- **The commit then has four paths:** the three files plus the migration file (`git add` it first). It lands on octoberBranch only, alongside the steps 2–4 flips, with TJ's yes. It reaches master in a release after Friday's three, never in a Friday tree.

## Rehearsal (K-41): receipt `REHEARSAL-20261208.txt`

On HEAD `cf3b39c8a` (206 rows, the Lines row pending), `flip_authority.py` `0f622e12`:
- steps 2, 3 and 4 as before: the test passed at baseline and after each; only rows 188, 200 and 201 changed;
- step 5 refused three ways first (`--add-from` with step 4; the wrong source sha; step 5 without `--add-from`), writing nothing;
- then step 5 added the file and row 207 and marked it applied: pins 206/206/152/30/24 → 207/207/153/30/24; the file is byte-equal to the applied text; the test passed;
- a second step 5 was refused (`already in the authority file`).
- **Separately (scratch):** with a later row (`20261215000000`) already present, step 5 inserted at 207, moved the later row to 208, and kept `order` = 1..n and the paths sorted.

## Rehearsal: `rehearse.sh`, receipt `REHEARSAL-20261206.txt`

**Setup:**
- `git archive` of the canonical HEAD (`9910eaa4`) into a scratch export, with `web/node_modules` linked. Nothing in the canonical tree changed.
- This HEAD already holds the RSO lane's pending row 204, so the total is 204.
- The full test ran before any flip, then after each step's flip.

**Results:**
- **Mode `head`:** baseline PASS.
  - Step 2 marked: the pins went 204/204/150/30/24, the sentence 204/150/30, and the test PASSED.
  - Step 3 marked: 151/30/23, then PASS.
  - Step 4 marked: 152/30/22, then PASS.
- **Mode `overlay`:** the same steps on the canonical tree's uncommitted copies of the three files, plus any untracked migrations. None differed from HEAD at the time. Same results.
- **What changed:** only `deploymentState` and `stateEvidence` on rows 188, 200 and 201, two pin lines in the test, and the one summary line.
- **Refused:** marking a row a second time (`row is 'applied'`), and a time not ending in `Z` (Dec 6 scratch run).
- **Negative check:** with the summary sentence left at the old count after step 4, the full test fails on that sentence (exit 1). This is the defect Chef found. Restoring the sentence makes it pass.

Thursday's numbers will differ if another lane adds or marks rows first. The script counts from the file as it stands then.
