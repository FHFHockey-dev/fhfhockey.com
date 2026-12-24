-- NOT APPLIED. FORGE accountability page, season range (TJ, 2026-12-22: prepare offline; applying it needs TJ's own yes).
-- Lets the page cover a whole season without reading every row into a web function.
--   1. index (player_id, game_id): one player-game's rows, and the last-five row beside each FORGE row.
--   2. view forge_accountability_graded_v: at most one row per skater and date (plus one per moved game), with what it counts as.
--   3. functions forge_accountability_totals (per player), forge_accountability_daily (per date) and
--      forge_accountability_coverage (per date: is the saved player list complete, and how much of it had a projection).
-- What a FORGE row counts as (`status`), checked in this order. The page follows the same rules:
--   position_unknown  no position on record, or G: left out of every figure, counted, and its numbers are not shown
--   moved             the game left this date (games.date changed) or was called off (PPD, CNCL): it belongs to no figure of this date
--   reported_out      chance to play was 0 and he has not been proven to dress: not a projection
--   no_number         no projected points (empty or NaN), whoever dressed: not a projection
--   open              no proven result yet
--   sat_out           projected, but proven not to have dressed; the 0 stored as his result is a convention, never a result
--   incomplete        dressed, but his result has no points (empty or NaN)
--   graded            everything else, including a player reported out who dressed anyway: his projected 0 is graded
-- Also:
--   * a row counts only on its own Eastern game date;
--   * an exact number is used before a re-aimed one, but a row without a number never hides one that has it, and never by result;
--   * nobody plays twice in a day: after a trade between two saves, the game he dressed for is kept, else the later game id;
--   * the last-five number is compared only when it exists and the two rows do not disagree about the result;
--   * `basis` and `baseline_basis` say what each number forecasts. Compare errors only over same_basis_games.
--   * coverage counts players, not rows. Its counts do not depend on any result, except which game a traded player is kept in.
-- games.date and game_schedule_state are refreshed by /api/v1/db/update-games, daily before the 11:00 UTC settle job. Until it has run,
-- a moved game still shows on its old date. Callers must end the range at yesterday: a future date reads "missing".
-- The view holds skaters only. Adding goalies takes a new reviewed migration.
-- Access: security invoker, service_role only; the ledger's own grants and RLS are unchanged. Writes no rows.
-- LOCKING: create index (not concurrently, because this file is one transaction) blocks ledger writes while it builds.
-- Apply it away from the 11:00 and 12:40 UTC jobs.
-- ROLLBACK, away from the same jobs: begin; set local lock_timeout = '5s';
--   drop function public.forge_accountability_coverage(date, date); drop function public.forge_accountability_daily(date, date); drop function public.forge_accountability_totals(date, date);
--   drop view public.forge_accountability_graded_v; drop index public.forge_served_forecast_ledger_player_game_idx; commit;
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

create index forge_served_forecast_ledger_player_game_idx on public.forge_served_forecast_ledger (player_id, game_id);

create view public.forge_accountability_graded_v with (security_invoker = true) as
with game_day as not materialized (
  select l.served_date, l.game_id, l.player_id, l.team_id, l.source, l.dressed, l.settled_at,
    case when l.exp_fantasy_points <> 'NaN' then l.exp_fantasy_points end as expected,
    case when l.act_fantasy_points <> 'NaN' then l.act_fantasy_points end as result,
    coalesce(l.participation_probability = 0, false) as reported_out,
    coalesce(l.forecast_basis, case when l.source = 'naive_last5' then 'conditional_dressed' else 'unconditional' end) as basis,
    coalesce(p.position::text <> 'G', false) as position_known,
    coalesce(g.date <> l.served_date or g.game_schedule_state in ('PPD', 'CNCL'), false) as moved
  from public.forge_served_forecast_ledger l
  left join public.games g on g.id = l.game_id
  left join public.players p on p.id = l.player_id
  where l.player_class = 'skater'
    and l.source in ('bridge_exact', 'bridge_reaimed', 'naive_last5')
    and l.served_date = (l.scheduled_at at time zone 'America/New_York')::date
), one_number as (
  select distinct on (served_date, game_id, player_id) * from game_day
  where source in ('bridge_exact', 'bridge_reaimed')
  order by served_date, game_id, player_id, (expected is not null) desc, (source = 'bridge_exact') desc
), one_game as (
  select n.*, row_number() over (partition by n.served_date, n.player_id, n.moved
    order by coalesce(n.dressed and n.settled_at is not null, false) desc, n.game_id desc) as place
  from one_number n
), counted as (
  select o.*, case when not o.position_known then 'position_unknown'
      when o.moved then 'moved'
      when o.reported_out and (o.settled_at is null or o.dressed is not true) then 'reported_out'
      when o.expected is null then 'no_number'
      when o.settled_at is null or o.dressed is null then 'open'
      when not o.dressed then 'sat_out'
      when o.result is null then 'incomplete'
      else 'graded' end as status
  from one_game o where o.place = 1 or o.moved
)
select c.served_date, c.game_id, c.player_id, c.team_id, c.source, c.status,
  c.reported_out, (c.position_known and not c.moved and not c.reported_out and c.expected is not null) as covered,
  case when c.position_known then c.expected end as projected,
  case when c.status in ('graded', 'no_number') and c.settled_at is not null and c.dressed then c.result end as actual,
  case when c.status = 'graded' and (b.result is null or b.result = c.result) then b.expected end as baseline,
  c.basis, case when c.status = 'graded' and (b.result is null or b.result = c.result) and b.expected is not null then b.basis end as baseline_basis
from counted c
left join game_day b on b.source = 'naive_last5' and b.served_date = c.served_date and b.game_id = c.game_id and b.player_id = c.player_id;

comment on view public.forge_accountability_graded_v is
  'FORGE accountability: one row per skater and game day, with what it counts as, its result and its last-five baseline. Skaters only. Service role only.';

-- Per player: sums and averages over graded games; every other kind of row is counted apart. Moved games and unknown positions are left out.
create function public.forge_accountability_totals(p_start date, p_end date)
returns table (player_id bigint, team_ids integer[], games integer, projected numeric, actual numeric, mae numeric, bias numeric, rmse numeric,
  matched_games integer, same_basis_games integer, matched_forge_mae numeric, matched_baseline_mae numeric,
  sat_out integer, open_games integer, incomplete integer, no_number integer, reported_out integer, reported_out_played integer)
language plpgsql stable security invoker set search_path = '' as $$
begin
  if p_start is null or p_end is null or not isfinite(p_start) or not isfinite(p_end) or p_start < date '2026-10-22' or p_end < p_start or p_end - p_start > 300 then
    raise exception 'forge_accountability: dates must run forward from 2026-10-22, 301 days at most' using errcode = '22023';
  end if;
  return query
  with rows as (
    select v.*, (v.status = 'graded') as ok, (v.baseline is not null) as matched
    from public.forge_accountability_graded_v v where v.served_date between p_start and p_end and v.status not in ('moved', 'position_unknown')
  )
  select r.player_id,
    (select array_agg(u.team order by u.place) from (select x.team, min(x.place) as place from unnest(array_agg(r.team_id order by r.served_date, r.team_id)) with ordinality x(team, place) group by x.team) u),
    (count(*) filter (where r.ok))::integer, sum(r.projected) filter (where r.ok), sum(r.actual) filter (where r.ok),
    avg(abs(r.projected - r.actual)) filter (where r.ok), avg(r.projected - r.actual) filter (where r.ok), sqrt(avg((r.projected - r.actual) ^ 2) filter (where r.ok)),
    (count(*) filter (where r.matched))::integer, (count(*) filter (where r.matched and r.basis = r.baseline_basis))::integer,
    avg(abs(r.projected - r.actual)) filter (where r.matched), avg(abs(r.baseline - r.actual)) filter (where r.matched),
    (count(*) filter (where r.status = 'sat_out'))::integer, (count(*) filter (where r.status = 'open'))::integer, (count(*) filter (where r.status = 'incomplete'))::integer,
    (count(*) filter (where r.status = 'no_number'))::integer, (count(*) filter (where r.status = 'reported_out'))::integer, (count(*) filter (where r.ok and r.reported_out))::integer
  from rows r group by r.player_id;
end $$;

-- Per date: plain sums, so the season headline and any 7-day figure can be pooled by player-game, never averaged from averages.
create function public.forge_accountability_daily(p_start date, p_end date)
returns table (served_date date, games integer, projected numeric, actual numeric, error_sum numeric, absolute_error_sum numeric, squared_error_sum numeric,
  matched_games integer, same_basis_games integer, matched_forge_error_sum numeric, matched_baseline_error_sum numeric,
  sat_out integer, open_games integer, incomplete integer, no_number integer, reported_out integer, reported_out_played integer, moved integer, position_unknown integer)
language plpgsql stable security invoker set search_path = '' as $$
begin
  if p_start is null or p_end is null or not isfinite(p_start) or not isfinite(p_end) or p_start < date '2026-10-22' or p_end < p_start or p_end - p_start > 300 then
    raise exception 'forge_accountability: dates must run forward from 2026-10-22, 301 days at most' using errcode = '22023';
  end if;
  return query
  with rows as (
    select v.*, (v.status = 'graded') as ok, (v.baseline is not null) as matched
    from public.forge_accountability_graded_v v where v.served_date between p_start and p_end
  )
  select r.served_date, (count(*) filter (where r.ok))::integer, coalesce(sum(r.projected) filter (where r.ok), 0), coalesce(sum(r.actual) filter (where r.ok), 0),
    coalesce(sum(r.projected - r.actual) filter (where r.ok), 0), coalesce(sum(abs(r.projected - r.actual)) filter (where r.ok), 0), coalesce(sum((r.projected - r.actual) ^ 2) filter (where r.ok), 0),
    (count(*) filter (where r.matched))::integer, (count(*) filter (where r.matched and r.basis = r.baseline_basis))::integer,
    coalesce(sum(abs(r.projected - r.actual)) filter (where r.matched), 0), coalesce(sum(abs(r.baseline - r.actual)) filter (where r.matched), 0),
    (count(*) filter (where r.status = 'sat_out'))::integer, (count(*) filter (where r.status = 'open'))::integer, (count(*) filter (where r.status = 'incomplete'))::integer,
    (count(*) filter (where r.status = 'no_number'))::integer, (count(*) filter (where r.status = 'reported_out'))::integer, (count(*) filter (where r.ok and r.reported_out))::integer,
    (count(*) filter (where r.status = 'moved'))::integer, (count(*) filter (where r.status = 'position_unknown'))::integer
  from rows r group by r.served_date order by r.served_date;
end $$;

-- Per date: a list is "known" when every game still on that date is on it, both teams list at least 18 skaters of known position, and every
-- saved FORGE or last-five row belongs to a listed player. A game missing from the games table stays on its saved date, as in the view.
create function public.forge_accountability_coverage(p_start date, p_end date)
returns table (game_date date, list_state text, eligible integer, forecast integer, position_unknown integer)
language plpgsql stable security invoker set search_path = '' as $$
begin
  if p_start is null or p_end is null or not isfinite(p_start) or not isfinite(p_end) or p_start < date '2026-10-22' or p_end < p_start or p_end - p_start > 300 then
    raise exception 'forge_accountability: dates must run forward from 2026-10-22, 301 days at most' using errcode = '22023';
  end if;
  return query
  with on_date as (
    select g.id, g.date as day, g."homeTeamId" as home, g."awayTeamId" as away, g.type from public.games g
    where g.date between p_start and p_end and (g.game_schedule_state is null or g.game_schedule_state not in ('PPD', 'CNCL'))
  ), listed as (
    select u.served_date, u.game_id, u.player_id, u.team_id, coalesce(p.position::text <> 'G', false) as position_known
    from public.forge_served_forecast_universe u left join public.games g on g.id = u.game_id left join public.players p on p.id = u.player_id
    where u.player_class = 'skater' and u.served_date between p_start and p_end and coalesce(g.date = u.served_date and (g.game_schedule_state is null or g.game_schedule_state not in ('PPD', 'CNCL')), true)
  ), saved as (
    select distinct l.served_date, l.game_id, l.player_id from public.forge_served_forecast_ledger l left join public.games g on g.id = l.game_id join public.players p on p.id = l.player_id
    where l.player_class = 'skater' and p.position::text <> 'G' and l.source in ('bridge_exact', 'bridge_reaimed', 'naive_last5') and l.served_date between p_start and p_end and coalesce(g.date = l.served_date and (g.game_schedule_state is null or g.game_schedule_state not in ('PPD', 'CNCL')), true)
  ), sizes as (
    select d.day, count(l.player_id) as players from on_date d cross join lateral (values (d.home), (d.away)) t(team_id)
    left join listed l on l.position_known and l.served_date = d.day and l.game_id = d.id and l.team_id = t.team_id where d.type in (2, 3) group by d.day, d.id, t.team_id
  ), games_ok as (
    select z.day, bool_and(z.players >= 18) as full_teams from sizes z group by z.day
  ), list_days as (
    select l.served_date as day, count(distinct l.player_id) filter (where l.position_known) as members, count(distinct f.player_id) as with_forecast,
      count(distinct l.player_id) filter (where not l.position_known) as unknown
    from listed l left join public.forge_accountability_graded_v f on f.covered and f.served_date = l.served_date and f.game_id = l.game_id and f.player_id = l.player_id
      and f.served_date between p_start and p_end group by l.served_date
  ), saved_days as (
    select v.served_date as day, bool_and(l.player_id is not null) as all_listed
    from saved v left join listed l on l.served_date = v.served_date and l.game_id = v.game_id and l.player_id = v.player_id group by v.served_date
  ), days as (select x.day from games_ok x union select x.day from list_days x union select x.day from saved_days x)
  select d.day, case when m.day is null then 'missing' when g.full_teams and coalesce(v.all_listed, true) then 'known' else 'incomplete' end,
    coalesce(m.members, 0)::integer, coalesce(m.with_forecast, 0)::integer, coalesce(m.unknown, 0)::integer
  from days d left join games_ok g on g.day = d.day left join list_days m on m.day = d.day left join saved_days v on v.day = d.day order by d.day;
end $$;

revoke all on table public.forge_accountability_graded_v from public, anon, authenticated, service_role;
grant select on table public.forge_accountability_graded_v to service_role;
revoke all on function public.forge_accountability_totals(date, date) from public, anon, authenticated, service_role;
revoke all on function public.forge_accountability_daily(date, date) from public, anon, authenticated, service_role;
revoke all on function public.forge_accountability_coverage(date, date) from public, anon, authenticated, service_role;
grant execute on function public.forge_accountability_coverage(date, date) to service_role;
grant execute on function public.forge_accountability_totals(date, date) to service_role;
grant execute on function public.forge_accountability_daily(date, date) to service_role;

commit;
