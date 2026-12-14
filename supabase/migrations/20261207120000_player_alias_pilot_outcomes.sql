-- The pending pilot also accepts the PRD R11 outcomes "publication withheld / private" (News withheld on an
-- editorial draft) and "no applicable reader" (News not_applicable), each with Lines not_applicable and zero
-- public reader changes. Only alias_review_claim_pilot changes: one approval, one decision, the exact armed
-- targets, the short expiry and every other check are those installed by 20261205021000. A target whose
-- dependency proof is missing or stale still returns 'stale' and stays open.
-- Rollback: rollback-20261207120000_player_alias_pilot_outcomes.sql restores the installed body verbatim.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

create or replace function public.alias_review_claim_pilot(p_owner uuid, p_approval uuid, p_decision uuid) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare
  permit public.player_alias_pending_pilot;
  approved public.player_alias_review_decisions;
  draft public.player_alias_review_previews;
  job public.tweet_pipeline_jobs;
  target public.player_alias_review_targets;
  queued public.lineup_unresolved_player_names;
  original jsonb; reader jsonb; news jsonb; lines jsonb;
  frozen_targets jsonb := '[]'; snapshots jsonb := '[]'; claimed_targets jsonb := '[]'; guards jsonb := '[]';
  lease_until timestamptz;
begin
  if p_owner is null or p_approval is null or p_decision is null then return jsonb_build_object('status','unauthorized'); end if;
  perform from public.player_alias_pilot_epoch where singleton for no key update nowait;
  if not found then return jsonb_build_object('status','unavailable'); end if;
  select * into permit from public.player_alias_pending_pilot where singleton;
  if not found or permit.approval_id<>p_approval or permit.decision_id<>p_decision then
    return jsonb_build_object('status','unauthorized');
  end if;
  if exists (select from public.player_alias_review_events e where e.effect_key='pilot-dispatch:'||p_approval
      or (e.decision_id=p_decision and e.kind='pilot_dispatched')) then
    return jsonb_build_object('status','duplicate');
  end if;
  if permit.expires_at<=clock_timestamp() then return jsonb_build_object('status','stale'); end if;

  -- Child target FK inserts take KEY SHARE here. Prevent phantoms through claim.
  select * into approved from public.player_alias_review_decisions where id=p_decision for update nowait;
  if not found then return jsonb_build_object('status','unavailable'); end if;
  if approved.scope<>'pending' or approved.mode<>'apply' or approved.alias_id is not null or approved.supersedes is not null
    or approved.actor->>'kind' is distinct from 'admin' or approved.actor->>'id' is distinct from permit.reviewer_id
    or approved.player_id is distinct from permit.player_id
    or exists (select from public.player_alias_rule_versions v where v.decision_id=p_decision) then
    return jsonb_build_object('status','stale');
  end if;
  select * into draft from public.player_alias_review_previews where id=approved.preview_id for share nowait;
  if not found or draft.actor<>approved.actor or draft.request->>'scope' is distinct from 'pending'
    or draft.request->>'mode' is distinct from 'apply' or draft.request->>'playerId' is distinct from permit.player_id::text
    or draft.manifest->'complete' is distinct from 'true'::jsonb
    or draft.manifest->>'idempotencyKey' is distinct from approved.idempotency_key::text
    or jsonb_typeof(draft.manifest->'targets') is distinct from 'array'
    or approved.created_at<draft.created_at or approved.created_at>draft.expires_at then
    return jsonb_build_object('status','stale');
  end if;
  if draft.manifest->'total' is distinct from to_jsonb(jsonb_array_length(draft.manifest->'targets')) then
    return jsonb_build_object('status','stale');
  end if;

  select * into job from public.tweet_pipeline_jobs where job_key='alias-decision:'||p_decision for update nowait;
  if not found then return jsonb_build_object('status','unavailable'); end if;
  if job.status='running' and (job.lease_expires_at is null or job.lease_expires_at>clock_timestamp()) then
    return jsonb_build_object('status','busy');
  end if;
  if job.status<>'pending' or job.owner is not null or job.lease_expires_at is not null or job.attempts<>0
    or job.payload->>'decisionId' is distinct from p_decision::text or job.next_attempt_at>clock_timestamp() then
    return jsonb_build_object('status','stale');
  end if;

  for target in select t.* from public.player_alias_review_targets t where decision_id=p_decision
    order by id limit 3 for update of t nowait
  loop
    original:=target.frozen->'original';
    if jsonb_array_length(snapshots)=2 or target.state<>'queued' or target.generation<>1 or target.attempts<>0
      or target.serviced_at is not null or target.prior_row is not null or target.written_row is not null
      or target.correction_id is not null or target.due_at>clock_timestamp() or target.queue_id is null
      or target.frozen->>'queueId' is distinct from target.queue_id::text
      or target.frozen->>'key' is distinct from target.target_key or target.frozen->>'classification' is distinct from 'eligible'
      or jsonb_typeof(original) is distinct from 'object' or nullif(original->>'captureKey','') is null
      or nullif(original->>'originalId','') is null
      or jsonb_typeof(target.frozen->'guards') is distinct from 'array'
      or jsonb_typeof(target.frozen->'readers') is distinct from 'array' then
      return jsonb_build_object('status','stale');
    end if;
    if not exists (select from jsonb_array_elements(target.frozen->'guards') g
        where g->>'table'=case original->>'family' when 'general' then 'line_source_snapshots' when 'ccc' then 'lines_ccc' end
          and (g#>>'{where,capture_key}'=original->>'captureKey'
            or g#>>'{where,tweet_id}' in (original->>'originalId',original->>'carrierId')
            or g#>>'{where,quoted_tweet_id}'=original->>'originalId'))
      or jsonb_array_length(target.frozen->'readers')<>2 then return jsonb_build_object('status','stale'); end if;
    select r into news from jsonb_array_elements(target.frozen->'readers') r where r->>'surface'='news';
    select r into lines from jsonb_array_elements(target.frozen->'readers') r where r->>'surface'='lines';
    -- Lines must be a verified absence for this exact original: both lookups that establish it are guarded.
    if lines->>'outcome' is distinct from 'not_applicable'
      or coalesce(lines#>'{expected,after}','null'::jsonb)<>'null'::jsonb
      then return jsonb_build_object('status','stale'); end if;
    if jsonb_typeof(news->'guards') is distinct from 'array' or jsonb_typeof(lines->'guards') is distinct from 'array'
      then return jsonb_build_object('status','stale'); end if;
    if not exists (select from jsonb_array_elements(lines->'guards') g where g->>'table'='line_source_captures'
          and (g#>'{where,original_identity}') @> to_jsonb(original->>'originalId'))
      or not exists (select from jsonb_array_elements(lines->'guards') g where g->>'table'='tweet_projection_reports'
          and g->'where'=jsonb_build_object('original_source_identity',original->>'originalId'))
      then return jsonb_build_object('status','stale'); end if;
    if news->>'outcome' in ('change','withheld') then
      -- An exact card edition: published (change) or an editorial draft that stays withheld. The identity
      -- binding is the same; only the declared audience differs. A withheld card needs a healthy control.
      if (news->>'outcome'='change' and news#>>'{expected,audience}' is distinct from 'published')
        or (news->>'outcome'='withheld' and news#>>'{expected,audience}' is distinct from 'authorized draft and published')
        or news#>>'{expected,after,subject,eventAfter,playerId}' is distinct from permit.player_id::text
        or news#>>'{expected,after,subject,linkAfter,player_id}' is distinct from permit.player_id::text
        or (news->>'outcome'='withheld' and (jsonb_typeof(news#>'{expected,control}') is distinct from 'string'
          or news#>>'{expected,control}'=news->>'key' or nullif(news#>>'{expected,reviewId}','') is null))
        then return jsonb_build_object('status','stale'); end if;
      if not exists (select from jsonb_array_elements(news->'guards') g where g->>'table'='news_feed_items' and (
            (g#>'{where,original_tweet_id}') @> to_jsonb(original->>'originalId')
            or (g#>'{where,source_tweet_id}') @> to_jsonb(original->>'originalId')
            or g#>>'{where,id}'=news->>'key'))
        then return jsonb_build_object('status','stale'); end if;
      if news->>'outcome'='withheld' then
        -- A withheld draft is corrected only with every dependency of its plan guarded (the card by original, by
        -- source/carrier and by its exact review; its player links; reviews by source/carrier and by quoted
        -- original) and a declared control that is a published card right now. A missing proof keeps it open.
        if news#>>'{expected,control}' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          then return jsonb_build_object('status','stale'); end if;
        if not exists (select from public.news_feed_items c where c.id=(news#>>'{expected,control}')::uuid
            and c.card_status='published' and c.published_at is not null)
          or not exists (select from jsonb_array_elements(news->'guards') g where g->>'table'='news_feed_items'
            and g->'where'=jsonb_build_object('original_tweet_id',original->>'originalId'))
          or not exists (select from jsonb_array_elements(news->'guards') g where g->>'table'='news_feed_items'
            and (select count(*) from jsonb_object_keys(g->'where'))=1
            and (g#>'{where,source_tweet_id}') @> to_jsonb(array_remove(array[original->>'originalId',original->>'carrierId'],null))
            and jsonb_typeof(g#>'{where,source_tweet_id}')='array')
          or not exists (select from jsonb_array_elements(news->'guards') g where g->>'table'='news_feed_items'
            and (select count(*) from jsonb_object_keys(g->'where'))=1
            and jsonb_typeof(g#>'{where,source_review_item_id}')='array'
            and (g#>'{where,source_review_item_id}') @> jsonb_build_array(news#>>'{expected,reviewId}'))
          or not exists (select from jsonb_array_elements(news->'guards') g where g->>'table'='news_feed_item_players'
            and g->'where'=jsonb_build_object('news_item_id',news->>'key'))
          or not exists (select from jsonb_array_elements(news->'guards') g where g->>'table'='tweet_pattern_review_items'
            and (select count(*) from jsonb_object_keys(g->'where'))=1
            and (g#>'{where,tweet_id}') @> to_jsonb(array_remove(array[original->>'originalId',original->>'carrierId'],null))
            and jsonb_typeof(g#>'{where,tweet_id}')='array')
          or not exists (select from jsonb_array_elements(news->'guards') g where g->>'table'='tweet_pattern_review_items'
            and g->'where'=jsonb_build_object('quoted_tweet_id',original->>'originalId'))
          then return jsonb_build_object('status','stale'); end if;
      end if;
    elsif news->>'outcome'='not_applicable' then
      -- No applicable News reader: no correction, no card in the plan, and a guarded single-key lookup for
      -- every dependency that proves the absence (cards by original, by source/carrier and by each exact
      -- review; reviews by source/carrier and by quoted original). A missing proof keeps the mention open.
      if news->>'key' is distinct from 'source:'||(original->>'originalId')
        or coalesce(news#>'{expected,after}','null'::jsonb)<>'null'::jsonb
        or news#>>'{expected,audience}' is distinct from 'published'
        or jsonb_typeof(news#>'{baseline,cards}') is distinct from 'array' or jsonb_array_length(news#>'{baseline,cards}')<>0
        or jsonb_typeof(news#>'{baseline,reviews}') is distinct from 'array'
        or not exists (select from jsonb_array_elements(news->'guards') g where g->>'table'='news_feed_items'
          and g->'where'=jsonb_build_object('original_tweet_id',original->>'originalId'))
        or not exists (select from jsonb_array_elements(news->'guards') g where g->>'table'='news_feed_items'
          and (select count(*) from jsonb_object_keys(g->'where'))=1
          and (g#>'{where,source_tweet_id}') @> to_jsonb(array_remove(array[original->>'originalId',original->>'carrierId'],null))
          and jsonb_typeof(g#>'{where,source_tweet_id}')='array')
        or not exists (select from jsonb_array_elements(news->'guards') g where g->>'table'='tweet_pattern_review_items'
          and (select count(*) from jsonb_object_keys(g->'where'))=1
          and (g#>'{where,tweet_id}') @> to_jsonb(array_remove(array[original->>'originalId',original->>'carrierId'],null))
          and jsonb_typeof(g#>'{where,tweet_id}')='array')
        or not exists (select from jsonb_array_elements(news->'guards') g where g->>'table'='tweet_pattern_review_items'
          and g->'where'=jsonb_build_object('quoted_tweet_id',original->>'originalId'))
        or (jsonb_array_length(news#>'{baseline,reviews}')>0 and not exists (select from jsonb_array_elements(news->'guards') g
          where g->>'table'='news_feed_items' and (select count(*) from jsonb_object_keys(g->'where'))=1
            and jsonb_typeof(g#>'{where,source_review_item_id}')='array'
            and (g#>'{where,source_review_item_id}') @> (news#>'{baseline,reviews}')))
        then return jsonb_build_object('status','stale'); end if;
    else
      return jsonb_build_object('status','stale');
    end if;
    for reader in select value from jsonb_array_elements(target.frozen->'readers') loop
      if jsonb_typeof(reader->'guards') is distinct from 'array' then return jsonb_build_object('status','stale'); end if;
      if jsonb_array_length(reader->'guards')=0 then return jsonb_build_object('status','stale'); end if;
      guards:=guards||(reader->'guards');
    end loop;
    guards:=guards||(target.frozen->'guards');
    select * into queued from public.lineup_unresolved_player_names where id=target.queue_id for update nowait;
    if not found or queued.status<>'pending' or queued.resolved_player_id is not null or queued.resolved_alias_id is not null
      or queued.updated_at is distinct from (target.frozen->>'revision')::timestamptz
      or exists (select from jsonb_array_elements(snapshots) s where s->>'queueId'=queued.id::text) then
      return jsonb_build_object('status','stale');
    end if;
    snapshots:=snapshots||jsonb_build_array(jsonb_build_object('id',target.id,'queueId',target.queue_id,'generation',target.generation,
      'revision',target.frozen->>'revision','frozenSha256',encode(sha256(convert_to(target.frozen::text,'UTF8')),'hex')));
    frozen_targets:=frozen_targets||jsonb_build_array(target.frozen);
    claimed_targets:=claimed_targets||jsonb_build_array(to_jsonb(target));
  end loop;
  if snapshots is distinct from (select jsonb_agg(s order by s->>'id') from jsonb_array_elements(permit.targets) s)
    or (select jsonb_agg(t order by t->>'key') from jsonb_array_elements(frozen_targets) t) is distinct from (
      select jsonb_agg(t order by t->>'key') from jsonb_array_elements(draft.manifest->'targets') t where t->>'classification'='eligible')
  then return jsonb_build_object('status','stale'); end if;

  perform public.alias_review_check_guards(guards);
  lease_until:=least(permit.expires_at,clock_timestamp()+interval '5 minutes');
  if lease_until<=clock_timestamp() then return jsonb_build_object('status','stale'); end if;

  insert into public.player_alias_review_events(effect_key,decision_id,kind,data)
    values('pilot-dispatch:'||p_approval,p_decision,'pilot_dispatched',jsonb_build_object(
      'approvalId',p_approval,'owner',p_owner,'transaction',pg_current_xact_id()::text,'leaseUntil',lease_until))
    on conflict (effect_key) do nothing;
  if not found then return jsonb_build_object('status','duplicate'); end if;
  update public.tweet_pipeline_jobs set status='running',owner=p_owner,lease_expires_at=lease_until,
    attempts=attempts+1,updated_at=clock_timestamp() where job_key=job.job_key;
  if not found then
    if lease_until<=clock_timestamp() then raise serialization_failure using message='Pilot permit expired before lease assignment'; end if;
    raise object_not_in_prerequisite_state using message='Pilot lease was not assigned';
  end if;
  return jsonb_build_object('status','claimed','job',jsonb_build_object('key',job.job_key,'decision',to_jsonb(approved),'targets',claimed_targets));
exception
  when lock_not_available or deadlock_detected then return jsonb_build_object('status','busy');
  when serialization_failure then return jsonb_build_object('status','stale');
  when others then return jsonb_build_object('status','unavailable');
end $$;

revoke all on function public.alias_review_claim_pilot(uuid,uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function public.alias_review_claim_pilot(uuid,uuid,uuid) to service_role;

commit;
