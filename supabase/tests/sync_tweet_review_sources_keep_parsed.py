#!/usr/bin/env python3
"""Disposable local PostgreSQL 15 proof for 20261224190000_sync_tweet_review_sources_keep_parsed.sql.

Unix socket only, made-up posts, no hosted credentials. The table comes from the 20260716112908 baseline (its team
foreign key left out) and the starting function from 20261121190000. Every case runs three times: before the migration
(a raw post replaces a parsed one), after it (it never does), and after the rollback (the old behaviour and definition
are back). The overlap cases use two real sessions; the second must be seen waiting on the first before that commits.
Run: LC_ALL=C python3 -I supabase/tests/sync_tweet_review_sources_keep_parsed.py (needs Homebrew postgresql@15 and psycopg2).
"""
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

import psycopg2

ROOT = Path(__file__).resolve().parents[2]
BASELINE = (ROOT / "supabase/migrations/20260716112908_production_schema_baseline.sql").read_text()
START = ROOT / "supabase/migrations/20261121190000_sync_tweet_review_sources_keep_delivery_time.sql"
MIGRATION = ROOT / "supabase/migrations/20261224190000_sync_tweet_review_sources_keep_parsed.sql"
ROLLBACK = ROOT / "supabase/tests/sync_tweet_review_sources_keep_parsed_rollback.sql"
PG = Path("/opt/homebrew/opt/postgresql@15/bin")
PORT = 55497
PAIRS = (("line_source_ifttt_events", "line_source_snapshots"), ("lines_ccc_ifttt_events", "lines_ccc"))
FN = "public.sync_tweet_review_sources_v1(jsonb)"
failures = 0


def check(name, ok, detail=""):
    global failures
    failures += not ok
    print(("PASS " if ok else "FAIL ") + name + (f": {detail}" if detail and not ok else ""))


def raw(table, key, text="raw"):
    return {"dedupe_key": key, "source_table": table, "source_row_key": f"event-{key}", "tweet_id": key, "team_id": None,
            "parser_filter_status": "processed", "keyword_hits": [], "review_text": text, "raw_text": text,
            "metadata": {"createdAtLabel": "today", "sourceProcessingStatus": "processed"}}


def parsed(table, key, text="parsed", evidence=True):
    return {"dedupe_key": key, "source_table": table, "source_row_key": f"snapshot-{key}", "tweet_id": key, "team_id": 7,
            "team_abbreviation": "BUF", "parser_classification": "injury", "parser_filter_status": "accepted",
            "keyword_hits": ["out"], "review_text": text, "raw_text": text,
            "metadata": {"retainedInterpretation": {"version": "1"}, "retainedGameId": 1,
                         **({"intakeRosterEvidence": {"players": []}} if evidence else {})}}


def main():
    tmp = Path(tempfile.mkdtemp(prefix="keepparsed-"))
    data, sock = tmp / "data", tmp / "sock"
    sock.mkdir()
    env = {k: v for k, v in os.environ.items() if k in ("PATH", "HOME", "USER", "TMPDIR")}
    env.update({"LC_ALL": "C", "LANG": "C", "TZ": "UTC"})
    subprocess.run([str(PG / "initdb"), "-D", str(data), "-A", "trust", "-U", "postgres", "--no-locale", "-E", "UTF8"], env=env, check=True, capture_output=True)
    subprocess.run([str(PG / "pg_ctl"), "-D", str(data), "-l", str(data / "log"), "-o", f"-p {PORT} -k {sock} -h ''", "-w", "start"], env=env, check=True, capture_output=True)

    def connect(role=None):
        conn = psycopg2.connect(host=str(sock), port=PORT, user="postgres", dbname="postgres")
        if role:
            with conn.cursor() as cur:
                cur.execute(f"set role {role}")
            conn.commit()
        return conn

    try:
        admin = connect()
        admin.autocommit = True
        cur = admin.cursor()
        table = re.search(r"CREATE TABLE public\.tweet_pattern_review_items \(\n.*?\n\);\n", BASELINE, re.S).group(0)
        cur.execute("create role anon; create role authenticated; create role service_role bypassrls;" + table + """
            alter table public.tweet_pattern_review_items add unique (dedupe_key);
            alter table public.tweet_pattern_review_items add primary key (id);
            create unique index on public.tweet_pattern_review_items (source_table, source_row_key);
            alter table public.tweet_pattern_review_items enable row level security;
            grant all on public.tweet_pattern_review_items to service_role;""")
        cur.execute(START.read_text())

        def definition():
            cur.execute(f"select pg_get_functiondef('{FN}'::regprocedure), proowner, proacl::text, prosecdef, provolatile, proconfig from pg_proc where oid = '{FN}'::regprocedure")
            return cur.fetchone()

        def row(key):
            cur.execute("select to_jsonb(t) from public.tweet_pattern_review_items t where dedupe_key = %s", (key,))
            found = cur.fetchone()
            return found and found[0]

        def send(conn, *rows):
            with conn.cursor() as c:
                c.execute("select public.sync_tweet_review_sources_v1(%s::jsonb)", (json.dumps(rows),))

        def one(*rows):
            conn = connect("service_role")
            send(conn, *rows)
            conn.commit()
            conn.close()

        def overlap(first, second):
            """The second session is waiting on the first one's row when the first commits."""
            a, b = connect("service_role"), connect("service_role")
            send(a, first)
            errors = []

            def later():
                try:
                    send(b, second)
                    b.commit()
                except psycopg2.Error as error:
                    errors.append(str(error))
            thread = threading.Thread(target=later)
            thread.start()
            waited = False
            for _ in range(1000):
                cur.execute("select %s = any(pg_blocking_pids(%s))", (a.info.backend_pid, b.info.backend_pid))
                waited = cur.fetchone()[0]
                if waited or not thread.is_alive():
                    break
                time.sleep(0.01)
            a.commit()
            thread.join(30)
            a.close()
            b.close()
            return waited and not errors and not thread.is_alive()

        def cases(phase, keeps):
            for raw_table, parsed_table in PAIRS:
                k = lambda name: f"{phase}-{raw_table}-{name}"
                label = f"[{phase}] {parsed_table}: "
                wins = lambda key: (row(key)["source_table"] == parsed_table) is keeps
                said = "the parsed post stays" if keeps else "the raw post replaces it (the fault)"

                key = k("raw-after-parsed")
                one(parsed(parsed_table, key))
                cur.execute("update public.tweet_pattern_review_items set review_status = 'reviewed', notes = 'kept' where dedupe_key = %s", (key,))
                before = row(key)
                one(raw(raw_table, key))
                check(label + "raw after parsed, " + said, wins(key) and (row(key) == before) is keeps, row(key))
                check(label + "raw after parsed, the person's review stays", row(key)["review_status"] == "reviewed" and row(key)["notes"] == "kept")

                key = k("parsed-after-raw")
                one(raw(raw_table, key))
                one(parsed(parsed_table, key))
                now = row(key)
                check(label + "parsed after raw, the parsed post is stored", now["source_table"] == parsed_table and now["team_id"] == 7
                      and now["metadata"]["intakeRosterEvidence"] == {"players": []}, now)

                for start in ("new", "raw stored", "parsed stored"):
                    for order in ("parsed first", "raw first"):
                        key = k(f"both-{start}-{order}")
                        if start != "new":
                            one((raw if start == "raw stored" else parsed)(raw_table if start == "raw stored" else parsed_table, key, "older"))
                        pair = [parsed(parsed_table, key, "newer"), raw(raw_table, key, "newer")]
                        ran = overlap(*(pair if order == "parsed first" else pair[::-1]))
                        now = row(key)
                        good = now["source_table"] == parsed_table and now["review_text"] == "newer" and now["team_id"] == 7
                        check(label + f"both at once, {start}, {order}, " + (said if order == "parsed first" else "the parsed post wins"),
                              ran and (good is keeps if order == "parsed first" else good), (ran, now))

                key = k("raw-raw")
                one(raw(raw_table, key, "one"))
                first = row(key)
                one(raw(raw_table, key, "two"))
                check(label + "raw over raw still updates and moves the clock", row(key)["review_text"] == "two" and row(key)["updated_at"] > first["updated_at"])

                key = k("parsed-parsed")
                one(parsed(parsed_table, key, "one"))
                first = row(key)
                one(parsed(parsed_table, key, "two", evidence=False))
                now = row(key)
                check(label + "parsed over parsed still updates, clears old roster evidence and moves the clock", now["review_text"] == "two"
                      and "intakeRosterEvidence" not in now["metadata"] and now["updated_at"] > first["updated_at"])

                keys = [k("batch-parsed"), k("batch-new"), k("batch-raw")]
                one(parsed(parsed_table, keys[0]), raw(raw_table, keys[2], "one"))
                one(*(raw(raw_table, key, "two") for key in keys))
                check(label + "one batch: the other posts are stored, " + said, wins(keys[0]) and all(row(key)["review_text"] == "two" for key in keys[1:]))

        original = definition()
        cases("before", False)
        cur.execute(MIGRATION.read_text())
        installed = definition()
        check("the migration changes the body only: owner, grants, security, volatility and search_path are equal", installed[0] != original[0] and installed[1:] == original[1:])
        cases("after", True)
        cur.execute(MIGRATION.read_text())
        check("a second run changes nothing", definition() == installed)
        for role in ("anon", "authenticated"):
            cur.execute(f"select has_function_privilege('{role}', '{FN}', 'execute')")
            check(f"{role} still cannot run it", cur.fetchone()[0] is False)
        cur.execute(ROLLBACK.read_text())
        check("the rollback restores the exact definition", definition() == original)
        cases("rolled back", False)
        admin.close()
    finally:
        subprocess.run([str(PG / "pg_ctl"), "-D", str(data), "-m", "fast", "-w", "stop"], env=env, capture_output=True)
        shutil.rmtree(tmp, ignore_errors=True)
    print(f"{failures} failed")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
