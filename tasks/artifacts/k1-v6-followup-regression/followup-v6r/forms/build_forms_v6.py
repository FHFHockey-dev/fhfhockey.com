"""Build v6's connector forms (K-55). Offline.

  python3 -I build_forms_v6.py <pins-v6.json> <out dir>

Sources: ../20261212090000_rankings_k1_input_check_rules.sql (v6 with b' inside) and ../rollback-v6.sql (without its
begin/commit), each executed byte for byte inside ONE top-level DO with its sha256 checked first (the K-37 pattern).
<pins-v6.json>: {"before": {...}, "after": {...}}: the state document (below) measured by forms-v6-test.sh on steps 2-4
(before) and on steps 2-4 + v6 (after). The state document is one jsonb: for each of v6's seven functions its md5
(pg_get_functiondef; null if absent) and EXECUTE for anon/authenticated/service_role; for the snapshot table whether it
exists, its RLS flag and any privilege of the three roles. The hold trigger function pins its md5 only (its EXECUTE
follows the schema's default privileges, which the forms must not depend on).
Writes APPLY-V6.sql, ROLLBACK-V6.sql, MIG-VERIFY-V6.sql (read only, one SELECT)."""
import hashlib, json, sys
from pathlib import Path

here = Path(__file__).resolve().parent
VERSION, NAME = "20261212090000", "rankings_k1_input_check_rules"
K1 = ("20261201150000", "20261207100000", "20261207090000", "20261205130000", VERSION)
THREE = ["20261201150000", "20261207090000", "20261207100000"]
FNS = ["public.read_k1_rebaseline_input_check(date)",
       "public.read_rankings_publication_readiness(integer,date,date)",
       "public.k1_rebaseline_record_hold()",
       "public.k1_input_check_compute(date)",
       "public.k1_readiness_compute(integer,date,date)",
       "public.k1_rebaseline_guard(integer,date,date)",
       "public.k1_rebaseline_snapshot(integer,date,date)",
       "public.k1_line_response_class(text,boolean)"]  # v6r (K-75)
TABLE = "public.k1_rebaseline_check_snapshot"


def sha(t):
    return hashlib.sha256(t.encode()).hexdigest()


def ledger_now():
    return ("(select coalesce(pg_catalog.array_agg(m.version::text order by m.version::text), '{}'::text[]) "
            "from supabase_migrations.schema_migrations as m where m.version::text in ("
            + ", ".join(f"'{v}'" for v in K1) + "))")


def arr(values):
    return "array[" + ", ".join(f"'{v}'" for v in sorted(values)) + "]::text[]"


def fn_entry(f):
    p = f"pg_catalog.to_regprocedure('{f}')"
    if f == "public.k1_rebaseline_record_hold()":
        # A trigger function: EXECUTE does not matter, and step 4 left it to the schema's default privileges
        # (../../migverify/README.md), so only its text is pinned.
        return (f"'{f}', pg_catalog.jsonb_build_object('md5', (select pg_catalog.md5(pg_catalog.pg_get_functiondef(x.oid)) "
                f"from pg_catalog.pg_proc as x where x.oid = {p}))")
    priv = lambda r: f"case when {p} is null then null else pg_catalog.has_function_privilege('{r}', {p}, 'execute') end"
    return (f"'{f}', pg_catalog.jsonb_build_object('md5', (select pg_catalog.md5(pg_catalog.pg_get_functiondef(x.oid)) "
            f"from pg_catalog.pg_proc as x where x.oid = {p}), 'anon', {priv('anon')}, "
            f"'authenticated', {priv('authenticated')}, 'service_role', {priv('service_role')})")


T = f"pg_catalog.to_regclass('{TABLE}')"
TPRIV = lambda r: (f"case when {T} is null then null else pg_catalog.has_table_privilege('{r}', {T}, "
                   f"'select,insert,update,delete,truncate,references,trigger') end")
STATE = ("pg_catalog.jsonb_build_object(" + ", ".join(fn_entry(f) for f in FNS)
         + f", '{TABLE}', pg_catalog.jsonb_build_object('exists', {T} is not null, "
           f"'rls', (select c.relrowsecurity from pg_catalog.pg_class as c where c.oid = {T}), "
           f"'anon', {TPRIV('anon')}, 'authenticated', {TPRIV('authenticated')}, 'service_role', {TPRIV('service_role')}))")


def form(kind, src, before, after, ledger_before, ledger_after, label):
    tag = f"k1_{kind}_v6"
    assert "$k1_src$" not in src and "$k1_state$" not in src
    op = (f"insert into supabase_migrations.schema_migrations (version, name) values ('{VERSION}', '{NAME}');"
          if kind == "apply" else f"delete from supabase_migrations.schema_migrations where version = '{VERSION}';")
    return f"""-- K1 v6 {kind} form: {label} (K-55: v6 with b' inside). Needs its own TJ yes.
-- ONE connector call: execute_sql(project_id, query = this whole file). Retries 0. Never re-send after an error or
-- timeout: run MIG-VERIFY-V6.sql once and send K1 the result instead.
-- Source sha256 {sha(src)} (checked below before anything runs; executed byte for byte).
-- Pre-state (else raise, nothing changes): role postgres; outside 09:55-11:05Z, 13:40-13:52Z, Sun 08:00-09:30Z;
-- K1 ledger exactly {sorted(ledger_before)}; v6's seven functions and table exactly the {'steps 2-4' if kind == 'apply' else 'v6'} state (md5s, grants).
-- Post-state (else raise and roll back): K1 ledger exactly {sorted(ledger_after)}; the {'v6' if kind == 'apply' else 'steps 2-4'} state exactly.
-- lock_timeout 5s.
do ${tag}$
declare
  v_src constant text := $k1_src${src}$k1_src$;
  v_pin constant text := '{sha(src)}';
  v_before constant jsonb := $k1_state${json.dumps(before, sort_keys=True)}$k1_state$::jsonb;
  v_after constant jsonb := $k1_state${json.dumps(after, sort_keys=True)}$k1_state$::jsonb;
  v_now constant timestamptz := pg_catalog.now();
  v_minute integer;
  v_n integer;
  v_state jsonb;
begin
  perform pg_catalog.set_config('lock_timeout', '5s', true);
  if current_user <> 'postgres' then raise exception '{tag}_role: %', current_user; end if;
  if pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_src, 'UTF8')), 'hex') <> v_pin then
    raise exception '{tag}_source';
  end if;
  v_minute := pg_catalog.date_part('hour', v_now at time zone 'UTC')::integer * 60
              + pg_catalog.date_part('minute', v_now at time zone 'UTC')::integer;
  if v_minute between 9 * 60 + 55 and 11 * 60 + 5 or v_minute between 13 * 60 + 40 and 13 * 60 + 52
     or (pg_catalog.date_part('isodow', v_now at time zone 'UTC') = 7 and v_minute between 8 * 60 and 9 * 60 + 30) then
    raise exception '{tag}_window: % UTC is inside 09:55-11:05Z, 13:40-13:52Z or Sunday 08:00-09:30Z',
      v_now at time zone 'UTC';
  end if;
  if {ledger_now()} is distinct from {arr(ledger_before)} then
    raise exception '{tag}_ledger_state: %', {ledger_now()};
  end if;
  v_state := {STATE};
  if v_state is distinct from v_before then
    raise exception '{tag}_state_before: %', v_state;
  end if;
  execute v_src;
  {op}
  get diagnostics v_n = row_count;
  if v_n <> 1 or {ledger_now()} is distinct from {arr(ledger_after)} then
    raise exception '{tag}_ledger';
  end if;
  v_state := {STATE};
  if v_state is distinct from v_after then
    raise exception '{tag}_state_after: %', v_state;
  end if;
  perform pg_catalog.pg_notify('pgrst', 'reload schema');
end
${tag}$;
"""


def main():
    pins = json.loads(Path(sys.argv[1]).read_text())
    out = Path(sys.argv[2]); out.mkdir(parents=True, exist_ok=True)
    mig = (here.parent / f"{VERSION}_{NAME}.sql").read_text()
    rb = (here.parent / "rollback-v6.sql").read_text()
    head = rb.index("begin;\n"); assert rb.endswith("commit;\n")
    rb_src = rb[:head] + rb[head + len("begin;\n"):-len("commit;\n")]
    four = sorted(THREE + [VERSION])
    (out / "APPLY-V6.sql").write_text(form("apply", mig, pins["before"], pins["after"], THREE, four,
                                           f"migration {VERSION}_{NAME} (v6)"))
    (out / "ROLLBACK-V6.sql").write_text(form("rollback", rb_src, pins["after"], pins["before"], four, THREE,
                                              "rollback-v6.sql without its begin/commit"))
    (out / "MIG-VERIFY-V6.sql").write_text(f"""-- K1 v6 verify ({VERSION}): read only, one SELECT. Decide with check_v6_verify.py.
begin transaction isolation level repeatable read read only;
set local lock_timeout = '2s';
set local statement_timeout = '30s';
set local search_path = pg_catalog;
select current_setting('transaction_read_only') as ro,
  {ledger_now()} as ledger,
  {STATE} as state;
""")
    for f in ("APPLY-V6.sql", "ROLLBACK-V6.sql", "MIG-VERIFY-V6.sql"):
        t = (out / f).read_text(); assert t.isascii(), f
        print(f, sha(t))


if __name__ == "__main__":
    main()
