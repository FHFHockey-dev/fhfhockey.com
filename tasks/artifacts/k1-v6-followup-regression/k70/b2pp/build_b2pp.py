#!/usr/bin/env python3
"""K-70 item 2, b'': publish_ranking_pair gets its own statement_timeout (60 s), as b' did for the P6 capture.
Writes the proposed migration, APPLY-B2PP.sql, ROLLBACK-B2PP.sql and READBACK-B2PP.sql.
Regenerates byte for byte:  python3 -I build_b2pp.py [check]"""
import hashlib, sys
from pathlib import Path
here = Path(__file__).resolve().parent
V, NAME = "20261212140000", "rankings_publish_pair_statement_timeout"
FN = "public.publish_ranking_pair(uuid,integer,date)"
DEF_BEFORE = "c11b603a395e8a077272763fe4e7f68b"  # md5(pg_get_functiondef): MIG-VERIFY-STEP2's pin (pins.json steps/2)
BODY = "cc750a340c7a23fcadc85163d7d8d4aeaf8874b31f2ff7bbc651c8b1627918d1"  # sha256(prosrc), unchanged by b''
CFG_BEFORE, CFG_AFTER = '{"search_path=\\"\\""}', '{"search_path=\\"\\"",statement_timeout=60s}'
mig = f"""-- b'' (K-70) for the Rankings pair publish. E2 and the daily dispatch call publish_ranking_pair through PostgREST
-- 12.0.2 as service_role, which has no statement_timeout of its own, so the authenticator's 8 s applies. PostgREST
-- hoists a function's statement_timeout into the request's transaction (b', and v6's two read_* wrappers, rely on the
-- same), lifting the 8 s for this call only. A direct SQL caller keeps its own limit.
-- Changes only proconfig: {{search_path=""}} -> {{search_path="",statement_timeout=60s}}. Body (prosrc cc750a34), owner,
-- SECURITY INVOKER and grants unchanged.
ALTER FUNCTION public.publish_ranking_pair(uuid, integer, date) SET statement_timeout = '60s';
"""
assert "$b2pp_mig$" not in mig
def q(s): return s.replace("'", "''")
STATE = (f"select md5(pg_catalog.pg_get_functiondef(p.oid)) as def_md5, encode(sha256(convert_to(p.prosrc, 'UTF8')), 'hex') as body_sha256,\n"
         f"  p.proconfig as config, p.prosecdef as secdef, p.proowner::regrole::text as owner, p.proacl::text as acl,\n"
         f"  (select count(*) from supabase_migrations.schema_migrations where version = '{V}') as ledger_rows,\n"
         f"  (select encode(sha256(convert_to(array_to_string(statements, ''), 'UTF8')), 'hex') from supabase_migrations.schema_migrations\n"
         f"   where version = '{V}') as ledger_statement_sha256\n"
         f"from pg_catalog.pg_proc p where p.oid = '{FN}'::regprocedure;\n")
apply = f"""-- K-70 b'' apply (needs TJ's yes; one connector call, or psql). Only after Thursday's MIG-VERIFY-STEP2 is VERIFIED:
-- that read pins this function's definition md5 ({DEF_BEFORE[:8]}), which b'' changes. One transaction: any failed
-- guard raises and nothing changes. Expect the receipt: body {BODY[:8]}, config {{search_path="",statement_timeout=60s}}, ledger 1.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';
do $g$
begin
  if not (select md5(pg_catalog.pg_get_functiondef(p.oid)) = '{DEF_BEFORE}' and p.proconfig::text = '{q(CFG_BEFORE)}'
          from pg_catalog.pg_proc p where p.oid = '{FN}'::regprocedure) then
    raise exception 'K70-b2pp refused: publish_ranking_pair is not step 2''s pinned definition {DEF_BEFORE[:8]} with config {{search_path=""}}; nothing changed';
  end if;
  if not exists (select 1 from supabase_migrations.schema_migrations where version = '20261201150000') then
    raise exception 'K70-b2pp refused: step 2 (20261201150000) is not recorded; nothing changed';
  end if;
  if exists (select 1 from supabase_migrations.schema_migrations where version = '{V}') then
    raise exception 'K70-b2pp refused: ledger row {V} exists; nothing changed';
  end if;
end $g$;
{mig}insert into supabase_migrations.schema_migrations (version, name, statements) values ('{V}', '{NAME}', array[$b2pp_mig${mig}$b2pp_mig$]);
do $c$
begin
  if not (select encode(sha256(convert_to(p.prosrc, 'UTF8')), 'hex') = '{BODY}' and p.proconfig::text = '{q(CFG_AFTER)}'
          from pg_catalog.pg_proc p where p.oid = '{FN}'::regprocedure) then
    raise exception 'K70-b2pp post-check failed: rolled back, nothing changed';
  end if;
end $c$;
notify pgrst, 'reload schema';
{STATE}commit;
"""
rollback = f"""-- K-70 b'' rollback (needs its own yes). Restores publish_ranking_pair to step 2's pinned definition ({DEF_BEFORE[:8]}) and
-- removes ledger row {V}. Run it BEFORE ROLLBACK-STEP2 if step 2 is ever rolled back (that form drops the function
-- by signature and would leave this ledger row behind). One transaction; any failed guard raises and nothing changes.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';
do $g$
begin
  if not (select encode(sha256(convert_to(p.prosrc, 'UTF8')), 'hex') = '{BODY}' and p.proconfig::text = '{q(CFG_AFTER)}'
          from pg_catalog.pg_proc p where p.oid = '{FN}'::regprocedure) then
    raise exception 'K70-b2pp rollback refused: publish_ranking_pair is not body {BODY[:8]} with b'''' config; nothing changed';
  end if;
  if not exists (select 1 from supabase_migrations.schema_migrations where version = '{V}') then
    raise exception 'K70-b2pp rollback refused: ledger row {V} is absent; nothing changed';
  end if;
end $g$;
ALTER FUNCTION public.publish_ranking_pair(uuid, integer, date) RESET statement_timeout;
delete from supabase_migrations.schema_migrations where version = '{V}';
do $c$
begin
  if not (select md5(pg_catalog.pg_get_functiondef(p.oid)) = '{DEF_BEFORE}' from pg_catalog.pg_proc p where p.oid = '{FN}'::regprocedure)
     or exists (select 1 from supabase_migrations.schema_migrations where version = '{V}') then
    raise exception 'K70-b2pp rollback post-check failed: rolled back, nothing changed';
  end if;
end $c$;
notify pgrst, 'reload schema';
{STATE}commit;
"""
readback = f"""-- K-70 b'' readback (read only; needs the same yes as the apply). Expect: body {BODY[:8]}, config
-- {{search_path="",statement_timeout=60s}}, secdef false, ledger_rows 1, ledger_statement_sha256 = the migration file's sha256.
begin transaction isolation level repeatable read read only;
select current_setting('transaction_read_only') as ro, x.* from ({STATE.rstrip().rstrip(';')}) as x;
"""
files = {f"{V}_{NAME}.sql": mig, "APPLY-B2PP.sql": apply, "ROLLBACK-B2PP.sql": rollback, "READBACK-B2PP.sql": readback}
expect = {"migration_sha256": hashlib.sha256(mig.encode()).hexdigest(), "body_sha256": BODY, "def_md5_before": DEF_BEFORE,
          "config_before": CFG_BEFORE, "config_after": CFG_AFTER}
if sys.argv[1:] == ["check"]:
    bad = [n for n, t in files.items() if (here / n).read_text() != t]
    print("regenerates byte for byte" if not bad else f"DIFFERS: {bad}"); sys.exit(1 if bad else 0)
for n, t in files.items(): (here / n).write_text(t)
for n in files: print(n, hashlib.sha256((here / n).read_bytes()).hexdigest()[:8])
print(expect)
