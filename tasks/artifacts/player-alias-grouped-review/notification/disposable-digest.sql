\set ON_ERROR_STOP on

-- Run on a newly initialized disposable database from the repository root.
create role anon;
create role authenticated;
create role service_role;
create table public.lineup_unresolved_player_names (
  id uuid primary key, status text not null, raw_name text not null, normalized_name text not null,
  team_id integer, team_abbreviation text, resolved_player_id integer, resolved_alias_id uuid,
  source text, tweet_id text, context_text text, metadata jsonb not null default '{}',
  created_at timestamptz not null default clock_timestamp(), updated_at timestamptz not null default clock_timestamp()
);
create table public.line_source_snapshots (
  capture_key text, source text, tweet_id text, quoted_tweet_id text, team_id integer, source_handle text,
  quoted_author_handle text, primary_text_source text, nhl_filter_status text, raw_text text, quoted_raw_text text, metadata jsonb
);
create table public.lines_ccc (like public.line_source_snapshots);
create table public.rosters ("playerId" bigint, "teamId" integer, "seasonId" bigint, created_at timestamptz, ended_at timestamptz, is_current boolean);
create table public.tweet_player_memberships (player_id bigint, team_id bigint, season_id bigint, membership_kind text, verified_at timestamptz, expires_at timestamptz);
create table public.fhfh_player_identities (nhl_player_id bigint, verification_status text, merged_into_id uuid);
create table public.tweet_pipeline_jobs (job_key text, status text, updated_at timestamptz);
\ir ../../../../supabase/migrations/20261123134136_player_alias_daily_digest.sql

insert into public.lineup_unresolved_player_names (id, status, raw_name, normalized_name, team_id, team_abbreviation, resolved_player_id, metadata)
values ('00000000-0000-4000-8000-000000000900','pending','Prior marker','prior marker',6,'BOS',8499001,
  '{"reviewKind":"missing_membership","identityResolved":true,"aliasReviewNotifiedAt":"2026-11-01T00:00:00Z"}');

do $$
declare
  first_recipient text := repeat('a',64);
  other_recipient text := repeat('b',64);
  utc_today date := timezone('UTC',clock_timestamp())::date;
  main_row uuid := '00000000-0000-4000-8000-000000000901';
  acknowledged uuid;
  uncertain uuid;
  reopened_batch uuid;
  reply jsonb;
begin
  assert not has_function_privilege('anon','public.claim_player_alias_digest(text)','execute');
  assert not has_function_privilege('authenticated','public.claim_player_alias_digest(text)','execute');
  assert has_function_privilege('service_role','public.claim_player_alias_digest(text)','execute');
  assert public.claim_player_alias_digest(first_recipient)->>'status' = 'paused';
  assert public.set_player_alias_digest_active(true, utc_today - 1);

  insert into public.lineup_unresolved_player_names (id, status, raw_name, normalized_name, team_id, team_abbreviation, resolved_player_id, metadata)
  values (main_row,'pending','Jordan Sample','jordan sample',6,'BOS',8499001,'{"reviewKind":"missing_membership","identityResolved":true}'),
    ('00000000-0000-4000-8000-000000000902','pending','Jordan Sample','jordan sample',6,'BOS',8499001,'{"reviewKind":"missing_membership","identityResolved":true}'),
    ('00000000-0000-4000-8000-000000000903','ignored','Ignored player','ignored player',6,'BOS',8499002,'{"reviewKind":"missing_membership","identityResolved":true}');

  reply := public.claim_player_alias_digest(first_recipient);
  assert reply->>'status' = 'claimed' and (reply->>'total')::int = 1, reply::text;
  assert reply#>>'{cases,0,name}' = 'Jordan Sample' and (reply#>>'{cases,0,occurrences}')::int = 2, reply::text;
  acknowledged := (reply->>'id')::uuid;
  reply := public.claim_player_alias_digest(first_recipient);
  assert reply->>'status' = 'unconfirmed' and (reply->>'id')::uuid = acknowledged, reply::text;
  perform public.confirm_player_alias_digest(acknowledged, 'fake-provider-accepted-once');
  perform public.confirm_player_alias_digest(acknowledged, 'fake-provider-accepted-once');
  begin
    perform public.confirm_player_alias_digest(acknowledged, 'different-provider-receipt');
    raise exception using errcode = 'XYZ01', message = 'conflicting receipt was accepted';
  exception when raise_exception then
    assert sqlerrm = 'Conflicting provider receipt';
  end;
  assert public.claim_player_alias_digest(first_recipient)->>'status' = 'day_closed';

  reply := public.claim_player_alias_digest(other_recipient);
  assert reply->>'status' = 'claimed' and (reply->>'id')::uuid <> acknowledged, reply::text;
  uncertain := (reply->>'id')::uuid;
  assert public.claim_player_alias_digest(other_recipient)->>'status' = 'unconfirmed';
  begin
    perform public.mark_player_alias_digest_not_sent(uncertain, 'fake-provider definitive rejection');
    raise exception using errcode = 'XYZ02', message = 'in-flight receipt was marked rejected';
  exception when raise_exception then
    assert sqlerrm = 'Alias digest batch is still in flight or already reconciled';
  end;
  update public.player_alias_digest_batches set utc_day = utc_today - 1, claimed_at = clock_timestamp() - interval '10 minutes' where id = uncertain;
  reply := public.claim_player_alias_digest(other_recipient);
  assert reply->>'status' = 'no_changes' and reply->>'quarantined' = '1', reply::text;
  perform public.mark_player_alias_digest_not_sent(uncertain, 'fake-provider definitive rejection');
  reply := public.claim_player_alias_digest(other_recipient);
  assert reply->>'status' = 'claimed' and (reply->>'id')::uuid <> uncertain, reply::text;
  perform public.confirm_player_alias_digest((reply->>'id')::uuid, 'fake-provider-recovery');

  update public.player_alias_digest_batches set utc_day = utc_today - 2 where id = acknowledged;
  update public.lineup_unresolved_player_names set status = 'resolved' where id = main_row;
  update public.lineup_unresolved_player_names set status = 'pending', updated_at = clock_timestamp() where id = main_row;
  update public.lineup_unresolved_player_names set status = 'pending' where id = main_row;
  assert (select alias_review_reopens from public.lineup_unresolved_player_names where id = main_row) = 1;
  reply := public.claim_player_alias_digest(first_recipient);
  assert reply->>'status' = 'claimed' and (reply->>'total')::int = 1, reply::text;
  reopened_batch := (reply->>'id')::uuid;
  assert (select jsonb_array_length(cases->0->'states') from public.player_alias_digest_batches where id = reopened_batch) = 1;
  assert (select (cases#>>'{0,states,0}')::jsonb->>3 from public.player_alias_digest_batches where id = reopened_batch) = '1';
  perform public.confirm_player_alias_digest(reopened_batch, 'fake-provider-reopen-once');
  assert public.claim_player_alias_digest(first_recipient)->>'status' = 'day_closed';
end;
$$;

create extension dblink;
do $$
declare
  connection text := format('dbname=%s host=%s port=%s', current_database(), current_setting('unix_socket_directories'), current_setting('port'));
  sql text := format('select public.claim_player_alias_digest(%L)', repeat('c',64));
  first_reply jsonb;
  second_reply jsonb;
begin
  perform dblink_connect('digest_first', connection);
  perform dblink_connect('digest_second', connection);
  perform dblink_exec('digest_first', 'begin');
  select reply into strict first_reply from dblink('digest_first', sql) as returned(reply jsonb);
  assert first_reply->>'status' = 'claimed';
  assert dblink_send_query('digest_second', sql) = 1;
  perform pg_sleep(0.03);
  assert dblink_is_busy('digest_second') = 1, 'The second claim did not wait for recipient custody';
  perform dblink_exec('digest_first', 'commit');
  select reply into strict second_reply from dblink_get_result('digest_second') as returned(reply jsonb);
  assert second_reply->>'status' = 'unconfirmed' and second_reply->>'id' = first_reply->>'id';
  perform dblink_disconnect('digest_first');
  perform dblink_disconnect('digest_second');
end;
$$;
select jsonb_build_object('pass',true, 'database', current_setting('server_version'), 'confirmedBatches',
  count(*) filter (where recipient_key <> 'legacy' and provider_id is not null), 'reconciledRejectedBatches',
  count(*) filter (where recipient_key <> 'legacy' and not_sent_evidence is not null),
  'legacyCarryover', (select count(*) from public.player_alias_digest_seen where recipient_key = 'legacy'),
  'competingClaimsSharedOneReceipt', true)
from public.player_alias_digest_batches;
