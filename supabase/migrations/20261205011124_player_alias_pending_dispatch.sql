-- A release restricted to pending mentions may coexist with older archive drafts and leases.
-- Keep the original RPCs intact for their callers. Fence this release before any claim or write.
begin;

-- A pending decision can own an immutable set of queue mentions, or a saved rule
-- with no targets. Never dispatch a mixed or detached archived manifest.
create function public.alias_review_pending_decision(p_decision uuid) returns boolean
language sql stable security invoker set search_path='' as $$
  select exists (
    select from public.player_alias_review_decisions d where d.id=p_decision and d.scope='pending'
      and (d.mode<>'undo' or exists (select from public.player_alias_review_decisions prior
        where prior.id=d.supersedes and prior.scope='pending'))
      and not exists (select from public.player_alias_review_targets t where t.decision_id=d.id
        and (t.queue_id is null or t.frozen->>'queueId' is distinct from t.queue_id::text
          or (d.mode='undo' and not exists (select from public.player_alias_review_targets previous
            where previous.id::text=t.frozen->>'priorTarget' and previous.decision_id=d.supersedes and previous.queue_id=t.queue_id))))
  )
$$;
create function public.alias_review_confirm_pending(p_id uuid, p_actor jsonb, p_key uuid)
returns jsonb language plpgsql volatile security invoker set search_path='' as $$
declare draft public.player_alias_review_previews; prior uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('alias-review:confirm', 0));
  select * into strict draft from public.player_alias_review_previews
    where id = p_id and actor = p_actor for update;
  if draft.request->>'scope' is distinct from 'pending'
    or exists (select from jsonb_array_elements(draft.manifest->'targets') t
      where t->>'classification' = 'eligible' and (t->>'queueId' is null or (t ? 'supersedesTarget' and not exists (
        select from public.player_alias_review_targets previous
        where previous.id::text=t#>>'{supersedesTarget,id}' and previous.queue_id::text=t->>'queueId'
          and public.alias_review_pending_decision(previous.decision_id)))))
  then raise exception using errcode='40001', message='This release only confirms existing pending mentions'; end if;
  if draft.request->>'mode'='undo' then
    select d.id into prior from public.player_alias_review_decisions d where d.id::text=draft.request->>'decisionId';
    if not found or not public.alias_review_pending_decision(prior) or exists (
      select from jsonb_array_elements(draft.manifest->'targets') t where t->>'classification'='eligible' and not exists (
        select from public.player_alias_review_targets previous where previous.decision_id=prior
          and previous.id::text=t->>'priorTarget' and previous.queue_id::text=t->>'queueId'))
    then raise exception using errcode='40001', message='This release only undoes existing pending mentions'; end if;
  end if;
  return public.alias_review_confirm(p_id, p_actor, p_key);
end $$;

create function public.alias_review_retry_pending(p_target uuid, p_actor jsonb, p_reason text)
returns boolean language plpgsql volatile security invoker set search_path='' as $$
declare decision uuid;
begin
  if p_actor->>'kind' is distinct from 'admin' or nullif(btrim(p_reason),'') is null then raise insufficient_privilege; end if;
  select t.decision_id into decision from public.player_alias_review_targets t
    where t.id=p_target and public.alias_review_pending_decision(t.decision_id);
  if not found then raise exception using errcode='40001', message='No pending mention matches this retry'; end if;
  -- Match the worker's lease/target lock order before entering the original retry.
  perform from public.tweet_pipeline_jobs j where j.job_key='alias-decision:'||decision
    and j.payload->>'decisionId'=decision::text for update;
  if not found then raise exception using errcode='40001', message='No pending job matches this retry'; end if;
  return public.alias_review_retry(p_target, p_actor, p_reason);
end $$;

create function public.alias_review_claim_pending(p_owner uuid) returns jsonb language plpgsql volatile security invoker set search_path='' as $$
declare j public.tweet_pipeline_jobs; result jsonb; decision uuid;
begin
  select jobs.* into j
    from public.tweet_pipeline_jobs jobs
    join public.player_alias_review_decisions d
      on jobs.job_key = 'alias-decision:' || d.id and jobs.payload->>'decisionId' = d.id::text
    where d.scope = 'pending' and public.alias_review_pending_decision(d.id) and jobs.status <> 'complete'
      and jobs.next_attempt_at <= clock_timestamp()
      and (jobs.status <> 'running' or jobs.lease_expires_at <= clock_timestamp())
    order by jobs.next_attempt_at, jobs.updated_at, jobs.job_key
    for update of jobs skip locked limit 1;
  if not found then return null; end if;
  if not public.claim_tweet_pipeline_job(j.job_key,p_owner,true) then return null; end if;
  decision:=(j.payload->>'decisionId')::uuid;
  with spent as (update public.player_alias_review_targets set state='exhausted',reason='Final attempt lost its lease; inspect stored evidence before retry.'
    where decision_id=decision and attempts>=8 and state in ('running','awaiting','deferred') returning *)
  insert into public.player_alias_review_events(effect_key,decision_id,target_id,queue_id,kind,data)
    select id||':exhausted:'||generation,decision_id,id,queue_id,'exhausted',jsonb_build_object('reason',reason) from spent on conflict do nothing;
  select jsonb_build_object('key',j.job_key,'decision',to_jsonb(d),'targets',
    (select coalesce(jsonb_agg(to_jsonb(batch) order by serviced_at nulls first,due_at,id),'[]') from
      (select * from public.player_alias_review_targets where decision_id=decision and state in ('queued','running','awaiting','deferred')
        and attempts<8 and due_at<=clock_timestamp() order by serviced_at nulls first,due_at,id limit 10) batch))
    into result from public.player_alias_review_decisions d where d.id=decision;
  return result;
end $$;

create function public.alias_review_pending_waiting() returns jsonb
language sql stable security invoker set search_path='' as $$
  select coalesce(jsonb_agg(to_jsonb(w)-'id' order by w.due_at,w.id), '[]'::jsonb)
  from (
    select t.id,t.state,t.reason,t.due_at from public.player_alias_review_targets t
    join public.player_alias_review_decisions d on d.id=t.decision_id
    where d.scope='pending' and public.alias_review_pending_decision(d.id) and t.state in ('deferred','exhausted','awaiting','conflict','queued','running')
    order by t.due_at,t.id limit 10
  ) w
$$;

revoke all on function public.alias_review_pending_decision(uuid), public.alias_review_confirm_pending(uuid,jsonb,uuid),
  public.alias_review_retry_pending(uuid,jsonb,text), public.alias_review_claim_pending(uuid),
  public.alias_review_pending_waiting() from public, anon, authenticated;
grant execute on function public.alias_review_pending_decision(uuid), public.alias_review_confirm_pending(uuid,jsonb,uuid),
  public.alias_review_retry_pending(uuid,jsonb,text), public.alias_review_claim_pending(uuid),
  public.alias_review_pending_waiting() to service_role;

commit;
