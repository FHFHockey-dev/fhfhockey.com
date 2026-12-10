"""Build K1's follow-up v6r (K-75): v6 (4b53259a) with two Lines rules. Offline.   python3 -I build_v6r.py <out dir>

Chef K-75, after two peer reviews: revise v6 instead of relying on Saturday's Lines gap rule. v6 e2a30bb4 stays the
approved fallback. Same version (20261212090000), so v6r replaces v6's text at 3.11 if TJ approves it.

1. Guard. v6's audit hash covers every watched-job audit from cutoff 00:00Z, so the */25 Lines job's zero-write
   ticks invalidated the snapshot (K-70). v6r leaves out a Lines audit that names no input and whose stored response
   is a zero-write class: up_to_date, no_eligible_games, processed_zero, a success listing no games ("these games
   []"), or (new, 2) failed_before_write. The input
   check ignores exactly those audits, so the snapshot still equals what the compute functions would return. A Lines
   audit that names an input, wrote lines (written_ids_listed), or failed with games (failed_listed) still invalidates.
2. Failures. v6 made any failed unnamed Lines audit inconclusive (provider_audit_names_no_input), permanently. v6r
   accepts two failure shapes that the route (web/pages/api/v1/db/update-line-combinations/index.ts, unchanged since
   b8fe1072ed, Oct 19) can only produce in these ways:
   failed_before_write  the response is exactly {"message":"...","success":false}: the handler's outer catch. Its
                        try block awaits only reads before the per-game writes, and every per-game write runs inside
                        Promise.allSettled, which never throws; so this shape means nothing was written.
   failed_listed        the scheduled path's 500 shape with "processed":0, "skipped":0 and a "failures" list as long
                        as "failed" (the route lists at most 10): no game succeeded and every failed game is named.
                        A failed game may still have written one team's lines before failing, so each listed game is
                        a touch, judged like written_ids_listed: a consumed game built before it makes the check stale.
   Any other failure (more than 10 failed, a success count above 0, skipped games, truncated, or any other shape)
   stays inconclusive.
Both rules live in one function, k1_line_response_class(text, boolean), used by the input check and the guard alike.
Writes: 20261212090000_rankings_k1_input_check_rules.sql (v6r) and rollback-v6r.sql.
"""
import hashlib
import sys
from pathlib import Path

here = Path(__file__).resolve().parent
v6dir = here.parent / "followup-v6"
mig = (v6dir / "20261212090000_rankings_k1_input_check_rules.sql").read_text()
rb = (v6dir / "rollback-v6.sql").read_text()
assert hashlib.sha256(mig.encode()).hexdigest().startswith("4b53259a"), "v6 migration is not 4b53259a"


def rep(s, old, new, n=1):
    assert s.count(old) == n, (s.count(old), old[:80])
    return s.replace(old, new)


CLASS_FN = r"""-- 0. v6r (K-75): one classifier of a Lines audit's stored response, shared by the input check and the guard.
create function public.k1_line_response_class(p_resp text, p_cut boolean) returns text
language sql immutable set search_path = '' as $$
  select case
    when p_resp = '' then 'no_response'
    when p_cut then 'truncated'
    when p_resp ~ '"success":true' and p_resp ~ '"message":"Recent current-season line combination data are up to date\.' then 'up_to_date'
    when p_resp ~ '"message":"No current-season games were eligible for line-combo updates\.' then 'no_eligible_games'
    when p_resp ~ '"success":true'
      and p_resp ~ '"message":"Successfully updated the line combinations for these games \[[0-9,]*\]"' then 'written_ids_listed'
    when p_resp ~ '"success":true' and p_resp ~ '"processed":0[,}]' then 'processed_zero'
    when p_resp ~ '"status":"skipped_external_feed_unavailable"' then 'partial_skipped'
    -- v6r rule 2: the handler's outer catch, {message, success:false} and nothing else: a read failed before any write.
    when p_resp ~ '^\{"message":"([^"\\]|\\.)*","success":false\}$' then 'failed_before_write'
    -- v6r rule 2: no game succeeded, none skipped, and every failed game is listed (the route lists at most 10).
    when p_resp ~ '^\{"success":false,' and p_resp ~ '\}$' and p_resp ~ '"processed":0,' and p_resp ~ '"skipped":0,'
      and p_resp ~ '"failed":[0-9]+,"failures":\['
      and (pg_catalog.regexp_match(p_resp, '"failed":([0-9]+),"failures":\['))[1]::bigint
        = (select pg_catalog.count(*) from pg_catalog.regexp_matches(p_resp, '\{"gameId":[0-9]{10},"message":', 'g'))
      then 'failed_listed'
    when p_resp ~ '"success":false' then 'failed'
    else 'other' end
$$;
revoke all on function public.k1_line_response_class(text, boolean) from public, anon, authenticated;
grant execute on function public.k1_line_response_class(text, boolean) to service_role;

"""

# The classifier goes first: the input check and the guard call it.
mig = rep(mig, "-- 1. The compute functions:", CLASS_FN + "-- 1. The compute functions:")
mig = rep(mig, """    select l.id, l.run_time, l.resp, case
      when l.resp = '' then 'no_response'
      when l.cut then 'truncated'
      when l.resp ~ '"success":true' and l.resp ~ '"message":"Recent current-season line combination data are up to date\\.' then 'up_to_date'
      when l.resp ~ '"message":"No current-season games were eligible for line-combo updates\\.' then 'no_eligible_games'
      when l.resp ~ '"success":true'
        and l.resp ~ '"message":"Successfully updated the line combinations for these games \\[[0-9,]*\\]"' then 'written_ids_listed'
      when l.resp ~ '"success":true' and l.resp ~ '"processed":0[,}]' then 'processed_zero'
      when l.resp ~ '"status":"skipped_external_feed_unavailable"' then 'partial_skipped'
      when l.resp ~ '"success":false' then 'failed'
      else 'other' end as class
""", """    select l.id, l.run_time, l.resp, public.k1_line_response_class(l.resp, l.cut) as class
""")
mig = rep(mig, """    where c.class = 'written_ids_listed' and x.g ~ '^\\d{10}$'
""", """    where c.class = 'written_ids_listed' and x.g ~ '^\\d{10}$'
    union all
    -- v6r rule 2: each game a failed_listed audit names may have had one team's lines written before it failed.
    select c.id, c.run_time, 'lines'::text, null::date, x.g[1]::bigint
    from line_class c, lateral regexp_matches(c.resp, '\\{"gameId":([0-9]{10}),"message":', 'g') x(g)
    where c.class = 'failed_listed'
""")
mig = rep(mig, "c.class in ('up_to_date', 'no_eligible_games', 'written_ids_listed', 'processed_zero')",
          "c.class in ('up_to_date', 'no_eligible_games', 'written_ids_listed', 'processed_zero', 'failed_before_write', 'failed_listed')", n=2)
mig = rep(mig, """      where a.run_time >= %3$L::date::timestamptz
        and a.job_name ~* '(nst|wgo|rolling|line-comb|power-play|update-games|forge-pipeline)'),""",
"""      where a.run_time >= %3$L::date::timestamptz
        and a.job_name ~* '(nst|wgo|rolling|line-comb|power-play|update-games|forge-pipeline)'
        -- v6r rule 1: a Lines audit the input check provably ignores (it names nothing, and its response wrote
        -- nothing) does not move the guard. The naming test is wider than the input check's, never narrower.
        and not (a.job_name like '%%update-line-combinations%%'
          and not (a.details ? 'nstProgress' or a.details ? 'rankingsSourceDate' or a.details ? 'context'
            or coalesce(a.details->>'url', '') ~ '([0-9]{4}-[0-9]{2}-[0-9]{2}|[0-9]{10})')
          and (public.k1_line_response_class(coalesce(a.details->>'response', a.details->>'responsePreview', ''),
              coalesce(a.details->>'responseTruncated', '') = 'true')
              in ('up_to_date', 'no_eligible_games', 'processed_zero', 'failed_before_write')
            -- a success that lists no games wrote nothing either (written_ids_listed with an empty list)
            or (public.k1_line_response_class(coalesce(a.details->>'response', a.details->>'responsePreview', ''),
              coalesce(a.details->>'responseTruncated', '') = 'true') = 'written_ids_listed'
              and coalesce(a.details->>'response', a.details->>'responsePreview', '') ~ 'for these games \\[\\]"')))),""")
mig = rep(mig, "-- K1 follow-up to 20261207090000, v6 (K-51/K-52, Dec 9). PROPOSED; not applied.",
          "-- K1 follow-up to 20261207090000, v6r (K-75, Dec 10: v6 4b53259a plus the two Lines rules below; build_v6r.py).\n"
          "-- v6r rule 1: a Lines audit that names nothing and wrote nothing leaves the guard unchanged. Rule 2: a Lines\n"
          "-- failure that provably wrote nothing, or names every game it failed on, is not inconclusive; listed games are\n"
          "-- touches. The v6 text follows.\n"
          "-- K1 follow-up to 20261207090000, v6 (K-51/K-52, Dec 9). PROPOSED; not applied.")
mig = rep(mig, "-- Rollback: rollback-v6.sql (step 4's texts verbatim; v6's objects dropped).",
          "-- Rollback: rollback-v6r.sql (step 4's texts verbatim; v6r's objects dropped).")

rb = rep(rb, "drop function public.k1_input_check_compute(date);\n",
         "drop function public.k1_input_check_compute(date);\ndrop function public.k1_line_response_class(text, boolean);\n")
rb = "-- v6r (K-75): rollback-v6.sql plus the drop of k1_line_response_class. Generated by build_v6r.py.\n" + rb

out = Path(sys.argv[1])
(out / "20261212090000_rankings_k1_input_check_rules.sql").write_text(mig)
(out / "rollback-v6r.sql").write_text(rb)
for f in ("20261212090000_rankings_k1_input_check_rules.sql", "rollback-v6r.sql"):
    print(hashlib.sha256((out / f).read_bytes()).hexdigest()[:8], f)
