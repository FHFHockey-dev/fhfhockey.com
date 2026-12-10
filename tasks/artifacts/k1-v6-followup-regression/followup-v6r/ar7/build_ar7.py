"""Build A-R7's guarded form (K-57, G3: Chef's decision, A-R7 deletes both ledger rows as the K-37 rollbacks do).
Offline.

  python3 -I build_ar7.py <out dir>

A-R7 retires the one-time K1 re-baseline after A-R5/A-R6: v6 (20261212090000) and step 4 (20261207090000) go; steps 2
and 3 stay. ONE top-level DO (the K-37 pattern), one connector call, retries 0:
  pre (else raise, nothing changes): role postgres; outside 09:55-11:05Z, 13:40-13:52Z, Sun 08:00-09:30Z; K1 ledger
    exactly steps 2-4 + v6; v6's seven functions and table exactly forms/pins-v6.json "after"; no running or
    ambiguous ranking_publication_dispatches row;
  effect: rollback-v6.sql (701d5ec1: step 4's texts back, v6's objects dropped), then the sealed
    rebaseline/rollback-k1-rebaseline.sql (c0f1311d: the shipped readiness back, step 4's objects dropped), each
    sha-pinned with its own begin;/commit; lines blanked; then delete ledger rows 20261212090000 and 20261207090000;
  post (else raise and roll back): K1 ledger exactly steps 2 and 3; readiness md5 the shipped e0784708; every v6 and
  step-4 object absent; steps 2 and 3's sentinels present.
Writes A-R7-RETIRE-REBASELINE.sql and MIG-VERIFY-AR7.sql (read only)."""
import hashlib, importlib.util, sys
from pathlib import Path

here = Path(__file__).resolve().parent
pre = here.parent
RB_V6 = (pre / "followup-v6/rollback-v6.sql", "ce637ea6669423fd296c6ca33e84c2bba6a2233a4995d1fc96989d1a98fd8084")
RB_S4 = (pre.parent / "rebaseline/rollback-k1-rebaseline.sql",
         "c0f1311d7c8fc53fbc1575c0ce760967b7eba07076d3f07ab2bd9afd2d891e64")
V2, V3, V4, RETIRED, V6 = "20261201150000", "20261207100000", "20261207090000", "20261205130000", "20261212090000"
K1 = (V2, V3, V4, RETIRED, V6)
LEDGER = "supabase_migrations.schema_migrations"
READINESS = "public.read_rankings_publication_readiness(integer,date,date)"
SHIPPED = "e0784708949e33c198af29d449deb215"
GONE_REL = ["public.ranking_readiness_rebaseline", "public.ranking_readiness_rebaseline_holds",
            "public.k1_rebaseline_check_snapshot"]
GONE_FN = ["public.read_k1_rebaseline_input_check(date)", "public.k1_rebaseline_hold_open(integer,date)",
           "public.k1_rebaseline_record_hold()", "public.k1_rebaseline_refuse_held_claim()",
           "public.k1_input_check_compute(date)", "public.k1_readiness_compute(integer,date,date)",
           "public.k1_rebaseline_guard(integer,date,date)", "public.k1_rebaseline_snapshot(integer,date,date)",
           "public.k1_line_response_class(text,boolean)"]  # v6r (K-75)
KEEP_REL = ["public.ranking_pair_stages", "public.ranking_pair_stage_receipts", "public.rolling_rewrite_ledger"]
KEEP_FN = ["public.rolling_writer_header(text)", "public.rolling_writer_is_receipt_bearing()"]

spec = importlib.util.spec_from_file_location("bf", pre / "followup-v6/forms/build_forms_v6.py")
bf = importlib.util.module_from_spec(spec); spec.loader.exec_module(bf)
import json
PINS_AFTER = json.loads((pre / "followup-v6/forms/pins-v6.json").read_text())["after"]


def sha(t):
    return hashlib.sha256(t.encode()).hexdigest()


def src(path, pin):
    t = path.read_text()
    assert sha(t) == pin, f"{path.name} is not {pin[:8]}"
    lines = t.split("\n")
    assert [l for l in lines if l in ("begin;", "commit;")] == ["begin;", "commit;"], path.name
    assert "$k1_src" not in t
    return t


LEDGER_NOW = (f"(select coalesce(pg_catalog.array_agg(m.version::text order by m.version::text), '{{}}'::text[]) "
              f"from {LEDGER} as m where m.version::text in ({', '.join(repr(v) for v in K1)}))")
arr = lambda vs: "array[" + ", ".join(f"'{v}'" for v in sorted(vs)) + "]::text[]"
MD5 = (f"(select pg_catalog.md5(pg_catalog.pg_get_functiondef(p.oid)) from pg_catalog.pg_proc as p "
       f"where p.oid = pg_catalog.to_regprocedure('{READINESS}'))")
absent = " and ".join([f"pg_catalog.to_regclass('{r}') is null" for r in GONE_REL]
                      + [f"pg_catalog.to_regprocedure('{f}') is null" for f in GONE_FN])
present = " and ".join([f"pg_catalog.to_regclass('{r}') is not null" for r in KEEP_REL]
                       + [f"pg_catalog.to_regprocedure('{f}') is not null" for f in KEEP_FN])
TAG = "k1_ar7"


def run_src(name, text, pin):
    return f"""  if pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to({name}, 'UTF8')), 'hex') <> '{pin}' then
    raise exception '{TAG}_source: {name}';
  end if;
  if (select pg_catalog.count(*) from pg_catalog.regexp_matches({name}, '^(begin|commit);$', 'gn')) <> 2 then
    raise exception '{TAG}_transaction_lines: {name}';
  end if;
  execute pg_catalog.regexp_replace({name}, '^(begin|commit);$', '', 'gn');
"""


def build():
    v6src, s4src = src(*RB_V6), src(*RB_S4)
    form = f"""-- K1 A-R7: retire the one-time re-baseline (K-57; G3, Chef: delete both ledger rows as the K-37 rollbacks do).
-- Needs its own TJ yes; run after A-R5 and A-R6. ONE connector call: execute_sql(project_id, query = this whole file).
-- Retries 0. Never re-send after an error or timeout: run MIG-VERIFY-AR7.sql once and send K1 the result instead.
-- Sources (sha-checked below, executed with their own begin;/commit; lines blanked): followup-v6/rollback-v6.sql
-- {RB_V6[1]}, then rebaseline/rollback-k1-rebaseline.sql {RB_S4[1]}.
-- Pre-state (else raise, nothing changes): role postgres; outside 09:55-11:05Z, 13:40-13:52Z, Sun 08:00-09:30Z;
-- K1 ledger exactly {sorted([V2, V3, V4, V6])}; v6's pinned state (forms/pins-v6.json after); no running or
-- ambiguous ranking_publication_dispatches row.
-- Effect: both rollbacks, then delete ledger rows {V6} and {V4}; one statement; lock_timeout 5s.
-- Post-state (else raise and roll back): K1 ledger exactly {sorted([V2, V3])}; readiness md5 the shipped {SHIPPED[:8]};
-- the re-baseline, hold, input-check and v6 objects absent; steps 2 and 3's objects present.
do ${TAG}$
declare
  v_src_v6 constant text := $k1_src_v6${v6src}$k1_src_v6$;
  v_src_s4 constant text := $k1_src_s4${s4src}$k1_src_s4$;
  v_pins constant jsonb := $k1_state${json.dumps(PINS_AFTER, sort_keys=True)}$k1_state$::jsonb;
  v_now constant timestamptz := pg_catalog.now();
  v_minute integer;
  v_n integer;
  v_state jsonb;
begin
  perform pg_catalog.set_config('lock_timeout', '5s', true);
  if current_user <> 'postgres' then raise exception '{TAG}_role: %', current_user; end if;
  v_minute := pg_catalog.date_part('hour', v_now at time zone 'UTC')::integer * 60
              + pg_catalog.date_part('minute', v_now at time zone 'UTC')::integer;
  if v_minute between 9 * 60 + 55 and 11 * 60 + 5 or v_minute between 13 * 60 + 40 and 13 * 60 + 52
     or (pg_catalog.date_part('isodow', v_now at time zone 'UTC') = 7 and v_minute between 8 * 60 and 9 * 60 + 30) then
    raise exception '{TAG}_window: % UTC is inside 09:55-11:05Z, 13:40-13:52Z or Sunday 08:00-09:30Z',
      v_now at time zone 'UTC';
  end if;
  if {LEDGER_NOW} is distinct from {arr([V2, V3, V4, V6])} then
    raise exception '{TAG}_ledger_state: %', {LEDGER_NOW};
  end if;
  v_state := {bf.STATE};
  if v_state is distinct from v_pins then
    raise exception '{TAG}_v6_state: %', v_state;
  end if;
  if exists (select 1 from public.ranking_publication_dispatches as d where d.status in ('running', 'ambiguous')) then
    raise exception '{TAG}_dispatch_in_flight';
  end if;
{run_src('v_src_v6', v6src, RB_V6[1])}{run_src('v_src_s4', s4src, RB_S4[1])}  delete from {LEDGER} as m where m.version::text in ('{V6}', '{V4}');
  get diagnostics v_n = row_count;
  if v_n <> 2 or {LEDGER_NOW} is distinct from {arr([V2, V3])} then
    raise exception '{TAG}_ledger_delete';
  end if;
  if {MD5} is distinct from '{SHIPPED}' then
    raise exception '{TAG}_readiness_not_restored: %', {MD5};
  end if;
  if not ({absent}) then
    raise exception '{TAG}_objects_present';
  end if;
  if not ({present}) then
    raise exception '{TAG}_steps_2_3_objects_missing';
  end if;
  perform pg_catalog.pg_notify('pgrst', 'reload schema');
end
${TAG}$;
"""
    verify = f"""-- K1 A-R7 verify: read only, one SELECT. Decide with check_ar7_verify.py.
begin transaction isolation level repeatable read read only;
set local lock_timeout = '2s';
set local statement_timeout = '30s';
set local search_path = pg_catalog;
select current_setting('transaction_read_only') as ro,
  {LEDGER_NOW} as ledger,
  {MD5} as readiness_md5,
  ({absent}) as rebaseline_objects_absent,
  ({present}) as steps_2_3_objects_present;
"""
    assert form.isascii() and verify.isascii()
    return form, verify


if __name__ == "__main__":
    out = Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)
    f, v = build()
    (out / "A-R7-RETIRE-REBASELINE.sql").write_text(f)
    (out / "MIG-VERIFY-AR7.sql").write_text(v)
    for n, t in (("A-R7-RETIRE-REBASELINE.sql", f), ("MIG-VERIFY-AR7.sql", v)):
        print(n, sha(t))
