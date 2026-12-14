-- Player Alias day-1 wiring (Friday decision memo Q3; TJ, Dec. 7, Option A).
-- Once PLAYER_ALIAS_GROUPED_REVIEW_ENABLED and PLAYER_ALIAS_GROUPED_REPLAY_POST_READY are on, the scheduled Vercel
-- GET of /api/v1/db/replay-player-aliases returns a read-only capability, so nothing runs the decision worker,
-- attribution retries or the legacy alias review mail. Three Supabase Cron jobs POST those routes instead, with the
-- Vault cron bearer (fhfh_internal.require_cron_request_headers, 20260716112910).
-- Apply only after the switches-on deployment is verified: on a switches-off deployment, POST {} runs the legacy
-- replay. No transaction statements here: the apply form runs this file byte for byte inside one DO statement.
-- Rollback: unschedule the three jobs (one statement), then drop the helper.

create or replace function fhfh_internal.invoke_player_alias_endpoint(p_job text)
returns bigint
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_path text;
  v_body jsonb := '{}'::jsonb;
  v_request bigint;
begin
  if p_job = 'decision-worker' then
    -- The due test of public.alias_review_claim_pending, so the worker is called only when it can claim a decision.
    if not exists (
      select
      from public.tweet_pipeline_jobs as jobs
      join public.player_alias_review_decisions as d
        on jobs.job_key = 'alias-decision:' || d.id and jobs.payload->>'decisionId' = d.id::text
      where jobs.status in ('pending', 'failed', 'running')
        and jobs.next_attempt_at <= pg_catalog.clock_timestamp()
        and (jobs.status <> 'running' or jobs.lease_expires_at <= pg_catalog.clock_timestamp())
        and d.scope = 'pending'
        and public.alias_review_pending_decision(d.id)
    ) then
      return null;
    end if;
    v_path := '/api/v1/db/replay-player-aliases';
  elsif p_job = 'attribution' then
    v_path := '/api/v1/db/replay-player-aliases';
    v_body := pg_catalog.jsonb_build_object('action', 'attribution');
  elsif p_job = 'review-mail' then
    -- The legacy GET sent this mail only when un-emailed pending names existed.
    if not exists (
      select
      from public.lineup_unresolved_player_names as q
      where q.status = 'pending' and q.metadata->>'aliasReviewNotifiedAt' is null
    ) then
      return null;
    end if;
    v_path := '/api/v1/db/send-player-name-alias-review';
  else
    raise exception using errcode = '22023', message = 'PLAYER_ALIAS_CRON_JOB_INVALID';
  end if;

  select net.http_post(
    url := 'https://fhfhockey.com' || v_path,
    body := v_body,
    headers := fhfh_internal.require_cron_request_headers()
      || pg_catalog.jsonb_build_object('Content-Type', 'application/json'),
    timeout_milliseconds := 120000
  ) into v_request;
  return v_request;
end;
$$;

revoke all on function fhfh_internal.invoke_player_alias_endpoint(text)
  from public, anon, authenticated, service_role;

do $$
declare
  v_job bigint;
begin
  if pg_catalog.to_regclass('cron.job') is null then
    raise exception using errcode = '55000', message = 'PLAYER_ALIAS_CRON_UNAVAILABLE';
  end if;

  for v_job in
    select j.jobid from cron.job as j where j.jobname in (
      'player-alias-decision-worker',
      'player-alias-attribution',
      'player-alias-review-mail'
    )
  loop
    perform cron.unschedule(v_job);
  end loop;

  perform cron.schedule(
    'player-alias-decision-worker',
    '* * * * *',
    $job$select fhfh_internal.invoke_player_alias_endpoint('decision-worker')$job$
  );
  perform cron.schedule(
    'player-alias-attribution',
    '*/10 * * * *',
    $job$select fhfh_internal.invoke_player_alias_endpoint('attribution')$job$
  );
  perform cron.schedule(
    'player-alias-review-mail',
    '5-59/10 * * * *',
    $job$select fhfh_internal.invoke_player_alias_endpoint('review-mail')$job$
  );
end
$$;
