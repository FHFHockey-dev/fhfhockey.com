"""K1: mark one A-R0 migration-authority row applied, then recompute every count that depends on it from the file.

Chef's assignment (Dec 6): K1 marks its own three rows applied on Thursday, each after that step's apply form and
MIG-VERIFY have passed. The pins in supportedBaselineMigration.test.ts are recomputed from the file each time, never
from a remembered count. Commit and test are separate steps (see README.md).

  python3 -I flip_authority.py --repo <checkout> --step <2|3|4> --applied-at <ISO Z> --verify-at <ISO Z> \
      --receipt <path> [--dry-run]
  python3 -I flip_authority.py --repo <checkout> --step 5 --add-from <DRAFT-AUTHORITY-ROW.json> --source <migration file> \
      --applied-at <ISO Z> --verify-at <ISO Z> --receipt <path> [--dry-run]

Step 5 (K-41, Chef Dec 8) is the follow-up 20261212090000, which has no row in the repository yet. With --add-from and
--source it first copies the migration file into supabase/migrations (refusing unless its sha256 is the pin, and unless
the target is absent or already byte-equal) and inserts the draft row as pending, in version order, renumbering
"order" to 1..n as the test requires; then it marks the row applied like the others.

Refuses (exit 1, nothing written) unless:
- the JSON file re-serialises byte for byte (indent 2, ensure_ascii False), so the edit is only the one row;
- the row exists once, has the expected sha256 and path, and is still "pending";
- each pin line in the test matches exactly once;
- the summary sentence in super-goal-final-summary.md (records; applied; unknown), which the same test checks,
  matches exactly once.
"""
import argparse
import hashlib
import json
import re
import sys
from pathlib import Path

AUTHORITY = "tasks/TASKS/repository-audit-remediation/migration-authority.json"
TEST = "web/lib/supabase/supportedBaselineMigration.test.ts"
SUMMARY = "tasks/TASKS/super-goal/super-goal-final-summary.md"
SUMMARY_SENTENCE = re.compile(
    r"(Current canonical migration authority: \[`migration-authority\.json`\]"
    r"\(\.\./repository-audit-remediation/migration-authority\.json\) \()"
    r"(\d+) source-authorized records; (\d+) applied by exact Production-ledger receipt; "
    r"(\d+) deployment state unknown\)\."
)

STEPS = {
    2: ("20261201150000_rankings_atomic_pair_publication",
        "d87f1e9020770c9d48a12840d84f4095cf8bd2355de57d8dbe6e0b8cc6418d4d"),
    3: ("20261207100000_rolling_stamp_integrity",
        "63d4578c5ad276b8419dc853bb383c4c585015d0052f7aec630fdc85a9d26a46"),
    4: ("20261207090000_rankings_k1_one_time_rebaseline",
        "b203457dfffe5e9975c75bf4dbf0662ac2516e76f627487466f59655e247f002"),
    5: ("20261212090000_rankings_k1_input_check_rules",
        "4b53259ad687f510342905942d21c90575f0802a8a8c8fa6126c18ab9bcdf5e2"),  # v6 (K-55); was v5 5ce6ae74
    6: ("20261212140000_rankings_publish_pair_statement_timeout",
        "768bb790f5863f7a85f4a8c47b873c799ef0a4a49e85e3258d6785c8f66410b7"),  # b'' (K-70/K-74)
}
FORMS = {  # apply form, MIG-VERIFY form (sha256 prefixes, prestage/applyforms and prestage/migverify)
    2: ("APPLY-STEP2.sql", "75f4ca08", "MIG-VERIFY-STEP2.sql", "1b60c1ca"),
    3: ("APPLY-STEP3.sql", "817f2c10", "MIG-VERIFY-STEP3.sql", "f316a8a9"),
    4: ("APPLY-STEP4.sql", "a5d6bab3", "MIG-VERIFY-STEP4.sql", "c4e256c7"),
    5: ("APPLY-V6.sql", "e2a30bb4", "MIG-VERIFY-V6.sql", "33bd3bd7"),  # prestage/followup-v6/forms
    6: ("APPLY-B2PP.sql", "55320739", "READBACK-B2PP.sql", "e68f340b"),  # prestage/k70/b2pp
}
ISO_Z = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$")


def fail(msg):
    print("REFUSED: " + msg)
    sys.exit(1)


def dump(d):
    return (json.dumps(d, indent=2, ensure_ascii=False) + "\n").encode()


def evidence(step, applied_at, verify_at, receipt):
    name, sha = STEPS[step]
    version, label = name.split("_", 1)
    apply_form, apply_sha, verify_form, verify_sha = FORMS[step]
    source = {5: "K1 prestage followup-v6, built from RK-prime 384858513", 6: "K1 prestage k70/b2pp"}.get(step, "RK-prime 384858513")
    checker = {5: "check_v6_verify.py (exit 0): ledger and v6's pinned state (seven function md5s and grants, the snapshot table) equal",
               6: "check_b2pp.py (exit 0, APPLIED): body cc750a34, config {search_path=\"\",statement_timeout=60s}, SECURITY INVOKER, ledger 1 with this file's sha256"
               }.get(step, "check_mig_verify.py (exit 0): ledger and every pinned catalog key equal")
    return (
        f"Production schema_migrations version {version} ({label}); applied {applied_at} by the K1 apply form "
        f"{apply_form} (sha256 {apply_sha}..., {source}), " + ("one transaction" if step == 6 else "one top-level DO statement")
        + f" in one execute_sql call, lock_timeout 5 s, 0 retries, with TJ's own approval for this step. The form refused unless the "
        f"version was absent and recorded (version, name) in the same transaction. Verification read {verify_at}: "
        f"{verify_form} (sha256 {verify_sha}...) VERIFIED by {checker}; reviewed sha256 {sha[:8]}... equals this row. "
        f"Receipt {receipt}."
    )


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--repo", required=True)
    ap.add_argument("--step", type=int, choices=sorted(STEPS), required=True)
    ap.add_argument("--applied-at")
    ap.add_argument("--verify-at")
    ap.add_argument("--receipt")
    ap.add_argument("--pending-only", action="store_true")  # step 5 with --add-from: add the row pending, no flip (K-56)
    ap.add_argument("--revert", action="store_true")  # steps 4 and 5 after A-R7: applied -> pending, reverted (K-57)
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--add-from")
    ap.add_argument("--source")
    a = ap.parse_args()
    if (a.add_from or a.source) and not (a.step in (5, 6) and a.add_from and a.source):
        fail("--add-from and --source go together, and only with --step 5 or 6")
    if a.revert and (a.step not in (4, 5) or a.add_from or a.pending_only):
        fail("--revert is only for steps 4 and 5, without --add-from or --pending-only")
    if a.pending_only:
        if not a.add_from or a.applied_at or a.verify_at or a.receipt:
            fail("--pending-only needs --step 5 --add-from --source and no applied/verify/receipt")
    else:
        for t in (a.applied_at, a.verify_at):
            if not t or not ISO_Z.match(t):
                fail(f"time {t!r} is not ISO-8601 UTC ending in Z")
        if not (a.receipt or "").strip():
            fail("empty receipt path")

    repo = Path(a.repo)
    apath, tpath, spath = repo / AUTHORITY, repo / TEST, repo / SUMMARY
    raw = apath.read_bytes()
    doc = json.loads(raw)
    if dump(doc) != raw:
        fail("authority file does not re-serialise byte for byte; edit by hand instead")

    name, sha = STEPS[a.step]
    rows = doc["migrations"]
    target, copy = repo / f"supabase/migrations/{name}.sql", None
    if a.add_from:
        draft = json.loads(Path(a.add_from).read_text())
        src = Path(a.source).read_bytes()
        if hashlib.sha256(src).hexdigest() != sha:
            fail(f"--source sha256 is not {sha[:8]}")
        if draft.get("path") != f"supabase/migrations/{name}.sql" or draft.get("sha256") != sha \
                or draft.get("deploymentState") != "pending":
            fail("the draft row is not the pending row for this file and sha")
        if any(r["path"] == draft["path"] for r in rows):
            fail("the row is already in the authority file; run without --add-from")
        if target.exists() and target.read_bytes() != src:
            fail("a different file already sits at the migration path")
        copy = None if target.exists() else src
        row = {k: draft[k] for k in ("path", "sha256", "sourceStatus", "deploymentState", "migrationClass",
                                     "rolloutGate", "stateEvidence")}
        rows.append(row)
        rows.sort(key=lambda r: Path(r["path"]).name)
        for i, r in enumerate(rows, 1):
            r["order"] = i
        rows[:] = [{"order": r["order"], **{k: v for k, v in r.items() if k != "order"}} for r in rows]
        print(f"added: {draft['path']} as pending, order {[r['path'] for r in rows].index(draft['path']) + 1}"
              f"{'' if copy else ' (file already present, byte-equal)'}")
    hits = [r for r in rows if r["path"] == f"supabase/migrations/{name}.sql"]
    if len(hits) != 1:
        fail(f"{len(hits)} rows for {name}")
    row = hits[0]
    if row["sha256"] != sha:
        fail(f"row sha256 {row['sha256'][:8]} is not {sha[:8]}")
    if a.revert:
        if row["deploymentState"] != "applied":
            fail(f"row is {row['deploymentState']!r}, not 'applied'")
    elif row["deploymentState"] != "pending":
        fail(f"row is {row['deploymentState']!r}, not 'pending'")
    if a.revert:
        row["deploymentState"] = "pending"
        row["stateEvidence"] = (
            f"Reverted (pending again): Production ledger row {name[:14]} deleted {a.applied_at} by K1's A-R7 form "
            f"A-R7-RETIRE-REBASELINE.sql (one top-level DO, one execute_sql call, 0 retries, TJ's own approval), which "
            f"ran followup-v6/rollback-v6.sql and rebaseline/rollback-k1-rebaseline.sql and deleted ledger rows "
            f"20261212090000 and 20261207090000. Verification read {a.verify_at}: MIG-VERIFY-AR7.sql RETIRED by "
            f"check_ar7_verify.py (exit 0). Earlier: " + row["stateEvidence"][:600] + f" Receipt {a.receipt}.")
    elif not a.pending_only:
        row["deploymentState"] = "applied"
        row["stateEvidence"] = evidence(a.step, a.applied_at, a.verify_at, a.receipt)
    new_raw = dump(doc)

    counts = {s: sum(r["deploymentState"] == s for r in rows) for s in ("applied", "unknown", "pending")}
    total = len(rows)
    if sum(counts.values()) != total:
        fail(f"states other than applied/unknown/pending present: {counts} of {total}")
    names = [Path(r["path"]).name for r in rows]
    if len(set(names)) != total:
        fail("duplicate migration names")

    text = tpath.read_bytes().decode("utf-8")
    pins = [
        (r"(expect\(migrationAuthorityRows\)\.toHaveLength\()(\d+)(\))", total),
        (r"(expect\(new Set\(activeMigrationNames\)\)\.toHaveLength\()(\d+)(\))", total),
    ] + [
        (r'(\(row\) => row\.deploymentState === "' + s + r'",\s*\),\s*\)\.toHaveLength\()(\d+)(\))', n)
        for s, n in counts.items()
    ]
    before = []
    for pat, n in pins:
        found = re.findall(pat, text)
        if len(found) != 1:
            fail(f"pin pattern matched {len(found)} times: {pat}")
        before.append(int(found[0][1]))
        text = re.sub(pat, lambda m, n=n: f"{m.group(1)}{n}{m.group(3)}", text)

    summary = spath.read_bytes().decode("utf-8")
    found = SUMMARY_SENTENCE.findall(summary)
    if len(found) != 1:
        fail(f"summary sentence matched {len(found)} times in {SUMMARY}")
    summary_before = [int(x) for x in found[0][1:]]
    summary = SUMMARY_SENTENCE.sub(
        lambda m: f"{m.group(1)}{total} source-authorized records; {counts['applied']} applied by exact "
                  f"Production-ledger receipt; {counts['unknown']} deployment state unknown).",
        summary,
    )

    print(f"step {a.step}: {name} " + ("added, stays pending" if a.pending_only else
                                       "applied -> pending (reverted)" if a.revert else "pending -> applied"))
    print(f"pins total/set/applied/unknown/pending: {before} -> "
          f"{[total, total, counts['applied'], counts['unknown'], counts['pending']]}")
    print(f"summary records/applied/unknown: {summary_before} -> {[total, counts['applied'], counts['unknown']]}")
    print("evidence: " + row["stateEvidence"])
    if a.dry_run:
        print("dry run: nothing written")
        return
    if copy is not None:
        target.write_bytes(copy)
    apath.write_bytes(new_raw)
    tpath.write_bytes(text.encode("utf-8"))
    spath.write_bytes(summary.encode("utf-8"))
    print(f"written: {AUTHORITY}, {TEST}, {SUMMARY}" + (f", {target.relative_to(repo)}" if copy is not None else ""))


if __name__ == "__main__":
    main()
