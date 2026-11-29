-- Receipt requests are sent after the application has acknowledged the projection
-- write and read back its exact first winner. The receipt time bounds that write
-- from above even if this separate transaction commits later.
create table public.goalie_projection_commit_receipts (
  report_key text primary key references public.tweet_projection_reports(report_key) on delete cascade,
  projection_created_at timestamptz not null,
  projection_digest bytea not null check (octet_length(projection_digest) = 32),
  acknowledged_at timestamptz not null check (acknowledged_at >= projection_created_at)
);

alter table public.goalie_projection_commit_receipts enable row level security;
revoke all on public.goalie_projection_commit_receipts from public, anon, authenticated, service_role;
grant select on public.goalie_projection_commit_receipts to service_role;

create function public.acknowledge_goalie_projection_commits_v1(p_reports jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  acknowledged timestamptz := pg_catalog.statement_timestamp();
  inserted integer;
begin
  if jsonb_typeof(p_reports) is distinct from 'array' then
    raise exception 'Expected an array of exact goalie projection winners';
  end if;
  if jsonb_array_length(p_reports) > 40 then
    raise exception 'At most 40 goalie projection winners can be acknowledged at once';
  end if;

  insert into public.goalie_projection_commit_receipts
    (report_key, projection_created_at, projection_digest, acknowledged_at)
  select p.report_key, p.created_at, pg_catalog.sha256(pg_catalog.convert_to(p.payload::text, 'UTF8')), acknowledged
  from pg_catalog.jsonb_to_recordset(p_reports) as requested(report_key text, payload jsonb)
  join public.tweet_projection_reports p on p.report_key = requested.report_key and p.payload = requested.payload
  join public.games g on g.id = p.game_id and g.date = p.report_date and p.team_id in (g."homeTeamId", g."awayTeamId")
  where p.created_at <= acknowledged and p.received_at <= acknowledged and acknowledged < g."startTime"
    and p.payload @? '$.interpretation.events[*] ? (@.goalieNamedBackupPair == true || @.goalieObservationContinuation == true)'
  order by p.report_key
  on conflict (report_key) do nothing;

  get diagnostics inserted = row_count;
  return inserted;
end;
$$;

revoke all on function public.acknowledge_goalie_projection_commits_v1(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.acknowledge_goalie_projection_commits_v1(jsonb) to service_role;

-- Joining in the same read prevents a receipt for old bytes from authorizing a
-- different payload under the same key, including during attribution repair.
create view public.tweet_projection_reports_with_goalie_receipts with (security_invoker = true) as
select p.report_key, p.team_id, p.game_id, p.report_date, p.interpretation_version, p.payload, p.created_at,
       p.payload @? '$.interpretation.events[*] ? (@.goalieNamedBackupPair == true || @.goalieObservationContinuation == true)' as protected_goalie,
       a.acknowledged_at as goalie_acknowledged_at
from public.tweet_projection_reports p
left join public.goalie_projection_commit_receipts a on a.report_key = p.report_key
  and a.projection_created_at = p.created_at
  and a.projection_digest = pg_catalog.sha256(pg_catalog.convert_to(p.payload::text, 'UTF8'));

revoke all on public.tweet_projection_reports_with_goalie_receipts from public, anon, authenticated, service_role;
grant select on public.tweet_projection_reports_with_goalie_receipts to service_role;
