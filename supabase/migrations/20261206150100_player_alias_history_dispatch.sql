-- Archive (history) decisions get their own scope-checked confirm, retry and exact-decision claim.
-- The pending-release RPCs, the pilot permit and its guards stay unchanged. The scope-blind originals
-- remain for their existing callers; this release never calls them for history.
begin;
set local lock_timeout = '5s';

-- A history decision owns only archived spans (no queue mention) and never saves an alias.
-- An undo must supersede another history decision.
create function public.alias_review_history_decision(p_decision uuid) returns boolean
language sql stable security invoker set search_path='' as $$
  select exists (
    select from public.player_alias_review_decisions d where d.id=p_decision and d.scope='history'
      and d.mode in ('apply','undo') and d.alias_id is null
      and (d.mode<>'undo' or exists (select from public.player_alias_review_decisions prior
        where prior.id=d.supersedes and prior.scope='history'))
      and not exists (select from public.player_alias_review_targets t where t.decision_id=d.id
        and (t.queue_id is not null or t.frozen->>'queueId' is not null
          or (d.mode='undo' and not exists (select from public.player_alias_review_targets previous
            where previous.id::text=t.frozen->>'priorTarget' and previous.decision_id=d.supersedes and previous.queue_id is null))))
  )
$$;

create function public.alias_review_confirm_history(p_id uuid, p_actor jsonb, p_key uuid)
returns jsonb language plpgsql volatile security invoker set search_path='' as $$
declare draft public.player_alias_review_previews; prior uuid;
begin
  if p_actor->>'kind' is distinct from 'admin' then raise insufficient_privilege; end if;
  perform pg_advisory_xact_lock(hashtextextended('alias-review:confirm', 0));
  select * into strict draft from public.player_alias_review_previews
    where id = p_id and actor = p_actor for update;
  if draft.request->>'scope' is distinct from 'history' or coalesce(draft.request->>'mode','') not in ('apply','undo')
    or exists (select from jsonb_array_elements(draft.manifest->'targets') t
      where t->>'classification' = 'eligible' and (t->>'queueId' is not null or t ? 'supersedesTarget'))
  then raise exception using errcode='40001', message='This route only confirms exact archived spans'; end if;
  if draft.request->>'mode'='undo' then
    select d.id into prior from public.player_alias_review_decisions d where d.id::text=draft.request->>'decisionId';
    if not found or not public.alias_review_history_decision(prior) or exists (
      select from jsonb_array_elements(draft.manifest->'targets') t where t->>'classification'='eligible' and not exists (
        select from public.player_alias_review_targets previous where previous.decision_id=prior
          and previous.id::text=t->>'priorTarget' and previous.queue_id is null))
    then raise exception using errcode='40001', message='This route only undoes existing archived decisions'; end if;
  end if;
  return public.alias_review_confirm(p_id, p_actor, p_key);
end $$;

create function public.alias_review_retry_history(p_target uuid, p_actor jsonb, p_reason text)
returns boolean language plpgsql volatile security invoker set search_path='' as $$
declare decision uuid;
begin
  if p_actor->>'kind' is distinct from 'admin' or nullif(btrim(p_reason),'') is null then raise insufficient_privilege; end if;
  select t.decision_id into decision from public.player_alias_review_targets t
    where t.id=p_target and t.queue_id is null and public.alias_review_history_decision(t.decision_id);
  if not found then raise exception using errcode='40001', message='No archived target matches this retry'; end if;
  -- Match the worker's lease/target lock order before entering the original retry.
  perform from public.tweet_pipeline_jobs j where j.job_key='alias-decision:'||decision
    and j.payload->>'decisionId'=decision::text for update;
  if not found then raise exception using errcode='40001', message='No archived job matches this retry'; end if;
  return public.alias_review_retry(p_target, p_actor, p_reason);
end $$;

-- Claims only the one named history decision. It never leases pending or pilot work.
create function public.alias_review_claim_history(p_owner uuid, p_decision uuid) returns jsonb
language plpgsql volatile security invoker set search_path='' as $$
declare j public.tweet_pipeline_jobs; result jsonb;
begin
  if p_owner is null or p_decision is null or not public.alias_review_history_decision(p_decision) then
    return jsonb_build_object('status','not_history');
  end if;
  select jobs.* into j from public.tweet_pipeline_jobs jobs
    where jobs.job_key='alias-decision:'||p_decision and jobs.payload->>'decisionId'=p_decision::text
      and jobs.status<>'complete' and jobs.next_attempt_at<=clock_timestamp()
      and (jobs.status<>'running' or jobs.lease_expires_at<=clock_timestamp())
    for update of jobs skip locked;
  if not found then return jsonb_build_object('status','idle'); end if;
  if not public.claim_tweet_pipeline_job(j.job_key,p_owner,true) then return jsonb_build_object('status','idle'); end if;
  with spent as (update public.player_alias_review_targets set state='exhausted',reason='Final attempt lost its lease; inspect stored evidence before retry.'
    where decision_id=p_decision and attempts>=8 and state in ('running','awaiting','deferred') returning *)
  insert into public.player_alias_review_events(effect_key,decision_id,target_id,queue_id,kind,data)
    select id||':exhausted:'||generation,decision_id,id,queue_id,'exhausted',jsonb_build_object('reason',reason) from spent on conflict do nothing;
  select jsonb_build_object('key',j.job_key,'decision',to_jsonb(d),'targets',
    (select coalesce(jsonb_agg(to_jsonb(batch) order by serviced_at nulls first,due_at,id),'[]') from
      (select * from public.player_alias_review_targets where decision_id=p_decision and state in ('queued','running','awaiting','deferred')
        and attempts<8 and due_at<=clock_timestamp() order by serviced_at nulls first,due_at,id limit 10) batch))
    into result from public.player_alias_review_decisions d where d.id=p_decision;
  return jsonb_build_object('status','claimed','job',result);
end $$;

revoke all on function public.alias_review_history_decision(uuid), public.alias_review_confirm_history(uuid,jsonb,uuid),
  public.alias_review_retry_history(uuid,jsonb,text), public.alias_review_claim_history(uuid,uuid) from public, anon, authenticated;
grant execute on function public.alias_review_history_decision(uuid), public.alias_review_confirm_history(uuid,jsonb,uuid),
  public.alias_review_retry_history(uuid,jsonb,text), public.alias_review_claim_history(uuid,uuid) to service_role;

commit;
