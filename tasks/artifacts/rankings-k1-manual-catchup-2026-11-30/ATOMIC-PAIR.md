# Atomic five-marker publish and rollback: offline candidate, revision 2 (2026-12-01)

**Status:** candidate in the canonical checkout (`octoberBranch`), uncommitted. Not applied or deployed. Verified on private PostgreSQL 15.19 and 17.11 fixtures. [Independent marker readback and input hashes](atomic-pair-readback.txt)

The local candidate refuses the old two-route catch-up and the composite-only R0. Production still uses the earlier writer.

**December 1 owner review.** The existing Claude publisher owner accepted revision 2 for physical five-marker atomicity and exact prior-cutoff rollback. The owner reviewed the implementation against the retained PG15/17 independent-session results. Failure before composite preserved every marker, publish advanced all five together, and rollback returned all five together to the prior serving state. The owner found no consumer requirement for November 29. [Rehearsal receipts](atomic-pair-readback.txt) · [Cutoff decision](PACKET.md#december-1-cutoff-decision)

The release gate still needs a bounded one-shot manual caller, a demonstrated budget for two readiness evaluations, and publish timing and request-count evidence. The 796-skater estimate is 544 write chunks before reads against the 1,000-request ceiling. The season-specific marker guard verifies row counts and key sets. Unmarked legacy writers can still overwrite payload values, and method versions are recorded per receipt without a row-level cross-check. Any separately approved rollout must keep legacy row writers idle from migration through matching application release. Shipping the app first risks an ambiguous claim if the freeze fails. Consumer value readback is still required on the eventual real cutoff.

**Revision 2 vs revision 1.** Revision 1 staged four public `writing` markers before the composite. Revision 2 never touches public `ranking_publications` while staging. Staging evidence is private, keyed by the running claim, and only the final RPC creates or changes the five public rows.

## Flow (shared by K1 and the manual pair catch-up)

1. **Claim:** `scheduled` (K1) or `manual_pair` (protected).
2. **`freeze_ranking_pair(claim, playerIds, metricKeys)`:** freezes the sorted cohort and metric set privately (`ranking_pair_stages`). It runs once per claim.
3. **Writers in `stage` mode** write rows as before. Each verified surface or window calls `stage_ranking_pair_receipt`. The receipt must match the frozen scope, with database-reported count equal to expected. The receipts go to private `ranking_pair_stage_receipts`, one per key; a duplicate is refused. The composite writer validates against the four private Rankings receipts plus the persisted `points_per_60` IDs. No public marker is read or written.
4. **`publish_ranking_pair(claim, season, date)`** runs in one transaction under the claim's advisory lock. It requires:
   - the running pair claim for that date;
   - the frozen scope;
   - exactly five receipts recorded after the freeze;
   - physical rows: every window exactly cohort × metrics, no extra player or metric, cohort composites with at least one MCM score;
   - a served cutoff still equal to the claim's prior cutoff;
   - a newer, past date.

   Then **one INSERT … ON CONFLICT** creates or updates exactly five public markers. It writes the frozen metric set, the receipts' exact counts, and `completed_at = updated_at =` the publish token. The composite also gets `started_at =` the token. The statement refuses to touch a public marker that is already complete. The publish token is stored on the claim.
5. **`rollback_ranking_pair(claim, token, evidence)`** runs in one transaction. It refuses:
   - while any claim is running or ambiguous;
   - unless that claim is a completed pair publish carrying this token, and not already rolled back;
   - unless its date is the served head;
   - without operator and receipt evidence.

   It flips exactly the five markers still carrying the token in both `completed_at` and `updated_at` to `writing`. The served cutoff must then equal the claim's **recorded prior cutoff** exactly. It records `rolledBackAt` and a `rollback` ledger row.
6. **Guard trigger:** refuses direct inserts (including initial writing markers), updates and deletes on the five protected 2026–27 marker keys. Manual routes refuse the paired 2026-27 5v5 scope with 409 before any claim or row.

**Integration point:** `publishDailyRankingPair(client, prepared, dispatchId)` in `web/lib/rankings/dailyRankingPair.ts`, called by `runClaimedRankingPair` in `dailyPublicationDispatch.ts`. K1 (`runDailyRankingPublication`) and `runManualRankingPairCatchUp` share it. No trigger surface calls the manual function, and none is added.

## Changed files

| File | Change |
|---|---|
| `supabase/migrations/20261201150000_rankings_atomic_pair_publication.sql` | private staging tables; `freeze_ranking_pair`, `stage_ranking_pair_receipt` (service-role invoker wrappers over restricted functions in rankings_internal); `publish_ranking_pair(uuid,int,date)`, `rollback_ranking_pair(uuid,timestamptz,jsonb)`; guard trigger; `manual_pair` and `rollback` modes |
| `web/lib/rankings/publicationDispatchLedger.ts` | `freezeRankingPair`, `recordRankingPairStageReceipt`, `publishRankingPair`, `claimManualRankingPair`; paired-scope refusal |
| `web/lib/rankings/entityMetricRankingWriter.ts`, `skaterCompositeWriter.ts` | `stage` option (status `staged`, private receipts, no public markers) |
| `web/lib/rankings/dailyRankingPair.ts`, `dailyPublicationDispatch.ts` | freeze → stage → publish; shared claimed path; `publishToken` in evidence |
| `web/pages/api/v1/db/update-entity-metric-rankings.ts`, `update-skater-composite-ratings.ts` | `touchesPairedScope` from the request |
| Tests | `dailyRankingPair.test.ts`; `__tests__/pages/api/internal/rankings-daily-publication.test.ts` (the ambiguous result came from the mock lacking the `pair` receipt); both manual route tests |
| `supabase/tests/rankings_atomic_pair.sh`, `rankings_atomic_pair_helpers.sql` | PG rehearsal |

## Offline rehearsal

```bash
PGBIN=/opt/homebrew/opt/postgresql@15/bin bash supabase/tests/rankings_atomic_pair.sh
```
```bash
PGBIN=/opt/homebrew/opt/postgresql@17/bin bash supabase/tests/rankings_atomic_pair.sh
```
```bash
cd web && npm test -- lib/rankings/dailyRankingPair.test.ts __tests__/pages/api/internal/rankings-daily-publication.test.ts __tests__/pages/api/v1/db/update-entity-metric-rankings.test.ts __tests__/pages/api/v1/db/update-skater-composite-ratings.test.ts
```
```bash
cd web && npm run typecheck
```

The rehearsal uses production scale: served L = 2026-11-19, target D = 2026-11-29, 796 skaters × 17 metrics × 4 windows (13,532 rows per window), 796 composites. Public `ranking_publications` is fingerprinted byte-for-byte (row count + md5 of every row's text) from independent sessions.

- **G1, guard:** R0, a direct `complete`, and a touch of a complete marker are refused. A pre-2026-27 season is untouched. D starts with **no public markers**. Snapshot `before`.
- **A1, first date:** claim, freeze (a second freeze is refused), stage four windows. An independent session confirms `before` byte-for-byte. Publish is refused (4 of 5 receipts). An injected writer failure records ambiguous, then failed through operator reconciliation. An independent session confirms `before` again, with L served.
- **A2, reattempt:** new claim. The failed claim's receipts don't count (0 of 5). Full staging is checked: duplicate, off-scope and miscounted receipts are refused, and `before` is unchanged. Drift is refused for: an extra skater, a missing row, an extra metric, composite +1 / −1 / no MCM, a moved cutoff, a wrong claim or date, and the failed claim. `before` stays unchanged.
- **P1, publish barrier:** A publishes, takes lock 1, and waits on lock 2 before COMMIT. B holds lock 2 and waits for lock 1. B then sees `before` byte-for-byte and L served, and releases A. After commit:
  - D is served by both `latest_ranking_publication_cutoff` and the reader-rule replica;
  - exactly five markers, each with token = `completed_at` = `updated_at`, and exact counts;
  - a replay is refused.
- **R1, rollback refusals:** active writer, wrong token, the failed claim, missing operator, one tampered marker (4 of 5 carry the token). Hash `published` unchanged.
- **R2, rollback barrier:** B sees `published` and D served while A's rollback is open. After commit:
  - the served cutoff equals the claim's recorded prior (L);
  - all five markers at D are `writing`;
  - a rollback receipt exists;
  - a repeat is refused.
- **S1, republish:** new claim and freeze; 0 of 5 receipts refused. Restaging leaves the public hash unchanged. Publish updates the five existing `writing` rows, and D is served. *Superseded by the 2026-12-04 edition seal (TJ, 2026-12-04): a rolled-back date is never reissued. Harness S1 now asserts the refusals, and S2 publishes a correction on a later date over pre-existing `writing` markers.*

**What this coverage is.** It is synthetic guard coverage at production cardinality, not a reconstruction of the Nov 29 production data. Fixture helpers call the real freeze, stage, publish and rollback RPCs, but they mirror the TypeScript writers' row upserts rather than running them.

## Remaining

- The seven writer/route/ledger test files passed 142 checks in total. The focused Matrix and Comparison four-window/season-composite test also passed. The full web typecheck reports three errors outside Rankings, one in homepage-loading.test.ts and two BigInt literal errors in ppcf-archive-pp-census.ts.
- The original two-route publication and R0 still describe deployed behavior. Only the local candidate contains this fix.
- The Nov 21 5v5 rolling/support gap (18 keys at D = Nov 29) still blocks a real catch-up cutoff.
- **Late repair receipt.** The manual pair calls the same readiness RPC before and after building. For a November 29 cutoff, that RPC considers a scoped rolling repair only if its completion time is strictly before December 1 at 00:00 UTC (November 30 at 7:00 p.m. Eastern). A future November 21 repair cannot qualify through that receipt window. Revision 3's off-day checks and a separate decision on the November 21 WGO exception do not change this predicate. Before authorizing a repair for this target, establish how its real receipt can qualify. Any historical admission change needs a separate review. [Writer admission](../../../web/lib/rankings/dailyPublicationDispatch.ts) · [Repair receipt predicate](../../../supabase/migrations/20261122145409_rankings_readiness_standalone_wgo.sql)
- PG15.19 and PG17.11 each exercised the current RPC on the repository's otherwise-ready November 17 fixture with no daily rolling receipt. With matching rolling/support stamps at November 18 23:59 UTC, the valid repair ending at 23:59:59.999999 UTC returned `ready`. Moving only its completion time to November 19 00:00:00 UTC returned `blocked` with `rolling_receipt_missing`. These are synthetic readiness checks, independent of the atomic marker tests.
- Applying the migration, any trigger surface for the manual catch-up, and any hosted run are separate approvals. The publish RPC's runtime under the production statement timeout (≈54k Rankings rows counted by index) is unmeasured.

## Edition seal (2026-12-04 amendment)

A 2026-27 date counts as issued once either of these holds:

- any paired marker for it is complete;
- any claim for it holds an atomic publish token. The token survives a rollback.

For an issued date the database refuses:

- a new `manual_pair` claim, whether D is the target or a write date;
- `publish_ranking_pair`;
- any INSERT, UPDATE or DELETE of 2026-27 5v5 skater Rankings rows or 5v5 composite rows dated that day, in any window or peer pool;
- TRUNCATE of either table, once any 2026-27 date is issued.

Row checks take the claim advisory lock shared, so a write that races a publish is either counted by the publish or refused after it.

**14-day bound and runbook rule.** A rolled-back date is retired. Readiness admits only cutoffs 1 to 14 days after the restored L. A rollback near L+14 can therefore leave no admissible correction date. **Before `rollback_ranking_pair`, confirm that a later admissible date exists:** at most L+14, with a slate and timely receipts. If none exists, record that the rollback hands the next edition to a PRD 2.2 historical decision.

## Seal-only rollback (write; needs its own approval; keeps the atomic pair)

```sql
begin;
drop trigger entity_metric_rankings_pair_edition_seal on public.entity_metric_rankings;
drop trigger skater_composite_ratings_pair_edition_seal on public.skater_composite_ratings;
drop trigger entity_metric_rankings_pair_edition_seal_truncate on public.entity_metric_rankings;
drop trigger skater_composite_ratings_pair_edition_seal_truncate on public.skater_composite_ratings;
drop function public.guard_ranking_pair_ranking_rows();
drop function public.guard_ranking_pair_composite_rows();
drop function public.guard_ranking_pair_truncate();
-- Claim and publish exactly as in the unsealed revision 2 (no issued-date checks).
create or replace function public.claim_ranking_publication_dispatch(
  p_season integer, p_date date, p_mode text, p_protect boolean, p_write_dates date[]
) returns jsonb language plpgsql volatile security invoker set search_path = '' as $$
declare
  owner_id uuid;
  prior_date date;
  has_writer boolean;
  result text := 'claimed';
  why text;
begin
  if p_season is null or p_date is null or p_protect is null or p_mode is null
    or p_mode not in ('scheduled','manual_rankings','manual_composites','manual_pair') then
    raise exception 'Invalid Rankings dispatch claim';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(1481197138, 20261118);
  if p_mode = 'scheduled' then
    select prior_cutoff into prior_date from public.ranking_publication_dispatches
    where mode = 'scheduled' and season_id = p_season and target_date = p_date;
    if found then
      return jsonb_build_object('outcome','duplicate','id',null,'priorCutoff',prior_date);
    end if;
  end if;
  select exists (select 1 from public.ranking_publication_dispatches where status in ('running','ambiguous'))
    into has_writer;
  prior_date := public.latest_ranking_publication_cutoff(p_season);
  if has_writer then
    result := 'busy'; why := 'Another writer is active or requires reconciliation.';
  elsif (p_protect or p_mode = 'scheduled') and prior_date is null then
    result := 'protected'; why := 'No eligible complete marked pair establishes the served cutoff.';
  elsif p_mode = 'scheduled' and p_date <= prior_date then
    result := 'protected'; why := 'Target is already served or older.';
  elsif p_mode = 'scheduled' and (
    exists (select 1 from public.ranking_publications
      where season_id=p_season and snapshot_date=p_date and strength_state='5v5'
        and peer_group_type='all_skaters' and peer_group_key in ('all','all_skaters')
        and ((surface='entity_metric_rankings'
          and (window_type,window_size) in (('season',0),('last_5',5),('last_10',10),('last_20',20)))
          or (surface='skater_composite_ratings' and (window_type,window_size)=('season',0))))
    or exists (select 1 from public.entity_metric_rankings
      where season_id=p_season and snapshot_date=p_date and entity_type='skater'
        and strength_state='5v5' and peer_group_type='all_skaters' and peer_group_key='all'
        and (window_type,window_size) in (('season',0),('last_5',5),('last_10',10),('last_20',20)))
    or exists (select 1 from public.skater_composite_ratings
      where season_id=p_season and snapshot_date=p_date and (window_type,window_size)=('season',0)
        and strength_state='5v5' and peer_group_type='all_skaters' and peer_group_key='all_skaters')
  ) then
    result := 'protected'; why := 'Target contains publication markers or physical rows; reconcile before recovery.';
  elsif p_protect and p_mode <> 'scheduled' and (
    coalesce(cardinality(p_write_dates),0) = 0 or array_position(p_write_dates,null) is not null
    or exists (select 1 from unnest(p_write_dates) d where d <= prior_date)
    or exists (select 1 from public.ranking_publication_dispatches
      where season_id = p_season and mode = 'scheduled' and target_date = any(p_write_dates))
  ) then
    result := 'protected'; why := 'A manual target is unknown, already served or has a scheduled attempt.';
  end if;
  if result = 'claimed' or p_mode = 'scheduled' then
    insert into public.ranking_publication_dispatches(season_id,target_date,mode,status,stage,prior_cutoff,reason,finished_at,evidence)
    values(p_season,p_date,p_mode,case when result='claimed' then 'running' else 'blocked' end,
      'claim',prior_date,why,case when result<>'claimed' then clock_timestamp() end,
      case when p_mode='scheduled' then '{}'::jsonb else jsonb_build_object('writeDates',p_write_dates) end)
    returning id into owner_id;
  end if;
  return jsonb_build_object('outcome',result,'id',case when result='claimed' then owner_id end,'priorCutoff',prior_date,'reason',why);
end;
$$;
create or replace function public.publish_ranking_pair(p_dispatch uuid, p_season integer, p_date date)
returns jsonb language plpgsql volatile security invoker set search_path = '' as $$
declare
  d public.ranking_publication_dispatches%rowtype;
  s public.ranking_pair_stages%rowtype;
  n integer;
  m integer;
  served date;
  w record;
  total bigint;
  scoped bigint;
  distinct_keys bigint;
  scored bigint;
  receipts integer;
  changed integer;
  published_at timestamptz;
  window_rows jsonb := '{}';
begin
  perform pg_catalog.pg_advisory_xact_lock(1481197138, 20261118);
  d := public.ranking_pair_claim(p_dispatch);
  if d.season_id is distinct from p_season or d.target_date is distinct from p_date then
    raise exception 'Atomic Rankings pair: % is not the claim for %', p_dispatch, p_date;
  end if;
  select * into s from public.ranking_pair_stages where dispatch_id = p_dispatch;
  if not found then raise exception 'Atomic Rankings pair: % has no frozen scope', p_dispatch; end if;
  n := cardinality(s.player_ids); m := cardinality(s.metric_keys);
  served := public.latest_ranking_publication_cutoff(p_season);
  if d.prior_cutoff is null or served is distinct from d.prior_cutoff or p_date <= served
     or p_date > (statement_timestamp() at time zone 'UTC')::date then
    raise exception 'Atomic Rankings pair: served cutoff % differs from the claim (%) or % is not a newer past date',
      served, d.prior_cutoff, p_date;
  end if;

  -- Five staging receipts from this claim, each with database-confirmed counts (table check).
  select count(*) into receipts from public.ranking_pair_stage_receipts r
  where r.dispatch_id = p_dispatch and r.recorded_at >= s.frozen_at
    and ((r.surface = 'entity_metric_rankings'
          and (r.window_type, r.window_size) in (('season', 0), ('last_5', 5), ('last_10', 10), ('last_20', 20))
          and r.expected_rows = n * m)
      or (r.surface = 'skater_composite_ratings' and (r.window_type, r.window_size) = ('season', 0)
          and r.expected_rows = n));
  if receipts <> 5 then
    raise exception 'Atomic Rankings pair: % of 5 staging receipts recorded for %', receipts, p_date;
  end if;

  -- Physical rows: each window holds exactly the frozen cohort x metric set; nothing missing or extra.
  for w in select * from (values ('season', 0), ('last_5', 5), ('last_10', 10), ('last_20', 20)) v(t, sz) loop
    select count(*),
      count(*) filter (where e.entity_id = any(s.player_ids) and e.metric_key = any(s.metric_keys)),
      count(distinct (e.entity_id, e.metric_key)) filter (where e.entity_id = any(s.player_ids) and e.metric_key = any(s.metric_keys))
    into total, scoped, distinct_keys
    from public.entity_metric_rankings e
    where e.entity_type = 'skater' and e.season_id = p_season and e.snapshot_date = p_date
      and e.strength_state = '5v5' and e.window_type = w.t and e.window_size = w.sz
      and e.peer_group_type = 'all_skaters' and e.peer_group_key = 'all';
    if total <> n * m or scoped <> n * m or distinct_keys <> n * m then
      raise exception 'Atomic Rankings pair: % has % rows (% in scope, % distinct); expected %',
        w.t, total, scoped, distinct_keys, n * m;
    end if;
    window_rows := window_rows || jsonb_build_object(w.t, total);
  end loop;

  select count(*), count(*) filter (where c.player_id = any(s.player_ids)),
    count(distinct c.player_id) filter (where c.player_id = any(s.player_ids)), count(c.mcm_score)
  into total, scoped, distinct_keys, scored
  from public.skater_composite_ratings c
  where c.season_id = p_season and c.snapshot_date = p_date and c.strength_state = '5v5'
    and c.window_type = 'season' and c.window_size = 0
    and c.peer_group_type = 'all_skaters' and c.peer_group_key = 'all_skaters';
  if total <> n or scoped <> n or distinct_keys <> n or scored = 0 then
    raise exception 'Atomic Rankings pair: season composites have % rows (% in cohort, % distinct, % scored); expected %',
      total, scoped, distinct_keys, scored, n;
  end if;

  -- Only now are public markers created or changed: five rows, one statement.
  published_at := clock_timestamp();
  perform pg_catalog.set_config('rankings.pair_marker_writer', 'atomic', true);
  insert into public.ranking_publications as p (surface, season_id, snapshot_date, strength_state, window_type,
    window_size, peer_group_type, peer_group_key, metric_set, min_gp, min_toi_seconds, methodology_version, status,
    expected_rows, db_written_rows, expected_entities, written_entities, started_at, completed_at, updated_at)
  select r.surface, p_season, p_date, '5v5', r.window_type, r.window_size, 'all_skaters', 'all',
    case when r.surface = 'entity_metric_rankings' then s.metric_keys else '{}'::text[] end, 1, 300,
    r.methodology_version, 'complete', r.expected_rows, r.db_written_rows, n, n,
    -- Windows count from the freeze; the composite starts at the publish instant, so the reader's
    -- rule (window completed_at <= composite started_at) holds for this one transaction.
    case when r.surface = 'skater_composite_ratings' then published_at else s.frozen_at end,
    published_at, published_at
  from public.ranking_pair_stage_receipts r where r.dispatch_id = p_dispatch
  on conflict (surface, season_id, snapshot_date, strength_state, window_type, window_size, peer_group_type, peer_group_key)
  do update set metric_set = excluded.metric_set, min_gp = excluded.min_gp, min_toi_seconds = excluded.min_toi_seconds,
    methodology_version = excluded.methodology_version, status = excluded.status,
    expected_rows = excluded.expected_rows, db_written_rows = excluded.db_written_rows,
    expected_entities = excluded.expected_entities, written_entities = excluded.written_entities,
    started_at = excluded.started_at, completed_at = excluded.completed_at, updated_at = excluded.updated_at
  where p.status <> 'complete';
  get diagnostics changed = row_count;
  perform pg_catalog.set_config('rankings.pair_marker_writer', '', true);
  if changed <> 5 then
    raise exception 'Atomic Rankings pair: % public markers written; expected 5', changed;
  end if;
  if public.latest_ranking_publication_cutoff(p_season) is distinct from p_date then
    raise exception 'Atomic Rankings pair: the served cutoff did not become %', p_date;
  end if;

  update public.ranking_publication_dispatches
    set stage = 'atomic_publish', updated_at = published_at,
      evidence = evidence || jsonb_build_object('publishToken', published_at, 'cohort', n,
        'metrics', m, 'rankingRows', window_rows, 'compositeRows', n),
      events = events || jsonb_build_array(jsonb_build_object('at', published_at, 'stage', 'atomic_publish',
        'status', 'running', 'servedCutoff', p_date, 'priorCutoff', d.prior_cutoff))
  where id = p_dispatch;
  return jsonb_build_object('published', p_date, 'priorCutoff', d.prior_cutoff, 'publishToken', published_at,
    'cohort', n, 'metrics', m, 'rankingRows', window_rows, 'compositeRows', n);
end;
$$;
drop function public.ranking_pair_date_issued(integer, date);
drop index public.ranking_dispatch_issued_token;
commit;
```

## Migration rollback (write; needs its own approval; roll the application back first)

```sql
begin;
-- Edition seal (2026-12-04 amendment):
drop trigger entity_metric_rankings_pair_edition_seal on public.entity_metric_rankings;
drop trigger skater_composite_ratings_pair_edition_seal on public.skater_composite_ratings;
drop trigger entity_metric_rankings_pair_edition_seal_truncate on public.entity_metric_rankings;
drop trigger skater_composite_ratings_pair_edition_seal_truncate on public.skater_composite_ratings;
drop function public.guard_ranking_pair_ranking_rows();
drop function public.guard_ranking_pair_composite_rows();
drop function public.guard_ranking_pair_truncate();
drop trigger ranking_publications_pair_guard on public.ranking_publications;
drop function public.guard_ranking_pair_markers();
drop function public.publish_ranking_pair(uuid, integer, date);
drop function public.rollback_ranking_pair(uuid, timestamptz, jsonb);
drop function public.stage_ranking_pair_receipt(uuid, text, text, integer, text, text[], integer, integer, integer, integer);
drop function public.freeze_ranking_pair(uuid, bigint[], text[]);
drop function rankings_internal.stage_ranking_pair_receipt(uuid, text, text, integer, text, text[], integer, integer, integer, integer);
drop function rankings_internal.freeze_ranking_pair(uuid, bigint[], text[]);
drop schema rankings_internal;
drop function public.ranking_pair_claim(uuid);
drop table public.ranking_pair_stage_receipts;
drop table public.ranking_pair_stages;
-- Claim exactly as in 20261118160000 (mode list without manual_pair, no issued-date check).
create or replace function public.claim_ranking_publication_dispatch(
  p_season integer, p_date date, p_mode text, p_protect boolean, p_write_dates date[]
) returns jsonb language plpgsql volatile security invoker set search_path = '' as $$
declare
  owner_id uuid;
  prior_date date;
  has_writer boolean;
  result text := 'claimed';
  why text;
begin
  if p_season is null or p_date is null or p_protect is null or p_mode is null
    or p_mode not in ('scheduled','manual_rankings','manual_composites') then
    raise exception 'Invalid Rankings dispatch claim';
  end if;
  -- Serializes only the claim transaction. The partial unique index holds the durable
  -- lock after it commits, across HTTP requests and process exits.
  perform pg_catalog.pg_advisory_xact_lock(1481197138, 20261118);
  if p_mode = 'scheduled' then
    select prior_cutoff into prior_date from public.ranking_publication_dispatches
    where mode = 'scheduled' and season_id = p_season and target_date = p_date;
    if found then
      return jsonb_build_object('outcome','duplicate','id',null,'priorCutoff',prior_date);
    end if;
  end if;
  -- Observe ownership before looking up the served date. A writer can complete
  -- between these two reads; a claim that saw it must remain busy.
  select exists (select 1 from public.ranking_publication_dispatches where status in ('running','ambiguous'))
    into has_writer;
  prior_date := public.latest_ranking_publication_cutoff(p_season);
  if has_writer then
    result := 'busy'; why := 'Another writer is active or requires reconciliation.';
  elsif (p_protect or p_mode = 'scheduled') and prior_date is null then
    result := 'protected'; why := 'No eligible complete marked pair establishes the served cutoff.';
  elsif p_mode = 'scheduled' and p_date <= prior_date then
    result := 'protected'; why := 'Target is already served or older.';
  elsif p_mode = 'scheduled' and (
    exists (select 1 from public.ranking_publications
      where season_id=p_season and snapshot_date=p_date and strength_state='5v5'
        and peer_group_type='all_skaters' and peer_group_key in ('all','all_skaters')
        and ((surface='entity_metric_rankings'
          and (window_type,window_size) in (('season',0),('last_5',5),('last_10',10),('last_20',20)))
          or (surface='skater_composite_ratings' and (window_type,window_size)=('season',0))))
    or exists (select 1 from public.entity_metric_rankings
      where season_id=p_season and snapshot_date=p_date and entity_type='skater'
        and strength_state='5v5' and peer_group_type='all_skaters' and peer_group_key='all'
        and (window_type,window_size) in (('season',0),('last_5',5),('last_10',10),('last_20',20)))
    or exists (select 1 from public.skater_composite_ratings
      where season_id=p_season and snapshot_date=p_date and (window_type,window_size)=('season',0)
        and strength_state='5v5' and peer_group_type='all_skaters' and peer_group_key='all_skaters')
  ) then
    result := 'protected'; why := 'Target contains publication markers or physical rows; reconcile before recovery.';
  elsif p_protect and p_mode <> 'scheduled' and (
    coalesce(cardinality(p_write_dates),0) = 0 or array_position(p_write_dates,null) is not null
    or exists (select 1 from unnest(p_write_dates) d where d <= prior_date)
    or exists (select 1 from public.ranking_publication_dispatches
      where season_id = p_season and mode = 'scheduled' and target_date = any(p_write_dates))
  ) then
    result := 'protected'; why := 'A manual target is unknown, already served or has a scheduled attempt.';
  end if;
  if result = 'claimed' or p_mode = 'scheduled' then
    insert into public.ranking_publication_dispatches(season_id,target_date,mode,status,stage,prior_cutoff,reason,finished_at,evidence)
    values(p_season,p_date,p_mode,case when result='claimed' then 'running' else 'blocked' end,
      'claim',prior_date,why,case when result<>'claimed' then clock_timestamp() end,
      case when p_mode='scheduled' then '{}'::jsonb else jsonb_build_object('writeDates',p_write_dates) end)
    returning id into owner_id;
  end if;
  return jsonb_build_object('outcome',result,'id',case when result='claimed' then owner_id end,'priorCutoff',prior_date,'reason',why);
end;
$$;
drop function public.ranking_pair_date_issued(integer, date);
drop index public.ranking_dispatch_issued_token;
-- Restore the original mode check only if no manual_pair/rollback ledger rows exist; otherwise keep it.
commit;
```
