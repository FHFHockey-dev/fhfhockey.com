begin;

create table public.player_alias_review_advanced_receipts (
  id uuid primary key default gen_random_uuid(),
  queue_id uuid not null,
  expected_revision timestamptz not null,
  new_revision timestamptz not null,
  actor_id text not null,
  operation text not null check (operation in ('split', 'membership', 'import')),
  evidence jsonb not null,
  outcome jsonb not null,
  created_at timestamptz not null default clock_timestamp(),
  unique (queue_id, expected_revision)
);
alter table public.player_alias_review_advanced_receipts enable row level security;
revoke all on public.player_alias_review_advanced_receipts from public, anon, authenticated, service_role;
grant select, insert on public.player_alias_review_advanced_receipts to service_role;

-- The official importer normally enqueues legacy name replay. This explicit administration flow records identity only.
create function public.alias_review_guard_advanced_import_job()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if current_setting('fhfh.alias_admin_import', true) = 'on' and new.job_key like 'alias-replay:prospect:%' then
    return null;
  end if;
  return new;
end;
$$;
revoke all on function public.alias_review_guard_advanced_import_job() from public, anon, authenticated, service_role;
create trigger alias_review_guard_advanced_import_job before insert on public.tweet_pipeline_jobs
for each row execute function public.alias_review_guard_advanced_import_job();

create function public.alias_review_record_advanced(
  p_queue_id uuid, p_expected_updated_at timestamptz, p_actor text,
  p_operation text, p_payload jsonb, p_guards jsonb default '[]'
)
returns jsonb language plpgsql volatile security invoker set search_path = '' as $$
declare
  q public.lineup_unresolved_player_names;
  original jsonb := p_payload->'original';
  part jsonb;
  original_body text;
  child_ids uuid[] := '{}'::uuid[];
  child_id uuid;
  char_start integer;
  char_end integer;
  start_units integer;
  end_units integer;
  previous_end integer := -1;
  literal text;
  selected_player_id bigint := (p_payload->>'playerId')::bigint;
  camp_url text := p_payload->>'campUrl';
  profile jsonb := p_payload->'profile';
  current_season_id bigint := (p_payload->>'seasonId')::bigint;
  now_at timestamptz := clock_timestamp();
  new_revision timestamptz;
  receipt uuid := gen_random_uuid();
  evidence jsonb;
  outcome jsonb;
  existing_url text;
  previous_import_switch text;
begin
  if nullif(btrim(p_actor), '') is null then raise insufficient_privilege; end if;
  if p_operation not in ('split', 'membership', 'import') or jsonb_typeof(p_payload) <> 'object' then
    raise invalid_parameter_value;
  end if;
  select * into q from public.lineup_unresolved_player_names where id = p_queue_id for update;
  if not found or q.updated_at is distinct from p_expected_updated_at or q.status <> 'pending'
     or exists (select 1 from public.player_alias_review_targets where queue_id = p_queue_id
       and state in ('queued','running','awaiting','deferred','conflict','exhausted')) then
    raise exception using errcode = '40001', message = 'The selected mention changed or already has outstanding verification.';
  end if;
  perform public.alias_review_check_guards(p_guards);

  if p_operation = 'split' then
    original_body := original->>'body';
    if q.metadata ? 'groupedSplit' or q.metadata->>'occurrenceOnly' = 'true' or q.resolved_player_id is not null or q.resolved_alias_id is not null then
      raise exception using errcode = '40001', message = 'This mention already has independently selected evidence or a split.';
    end if;
    if original_body is null or original->>'units' <> 'utf16' or original->>'hash' is distinct from encode(sha256(convert_to(original_body,'UTF8')),'hex')
       or jsonb_array_length(p_guards) < 1 or jsonb_typeof(p_payload->'parts') <> 'array' or jsonb_array_length(p_payload->'parts') <> 2
       or nullif(original->>'captureKey','') is null or nullif(original->>'originalId','') is null
       or p_payload#>>'{parts,0,playerId}' is not distinct from p_payload#>>'{parts,1,playerId}' then
      raise invalid_parameter_value;
    end if;
    for part in select value from jsonb_array_elements(p_payload->'parts') order by (value->>'start')::integer loop
      literal := part->>'literal';
      char_start := (part->>'characterStart')::integer;
      char_end := (part->>'characterEnd')::integer;
      start_units := char_start + length(regexp_replace(left(original_body,char_start), U&'[^\+010000-\+10FFFF]','','g'));
      end_units := char_end + length(regexp_replace(left(original_body,char_end), U&'[^\+010000-\+10FFFF]','','g'));
      if char_start is null or char_end is null or char_start < 0 or char_end <= char_start or char_end > length(original_body)
         or start_units is distinct from (part->>'start')::integer or end_units is distinct from (part->>'end')::integer
         or start_units < (original->>'start')::integer or end_units > (original->>'end')::integer or previous_end > start_units
         or substr(original_body,char_start+1,char_end-char_start) is distinct from literal
         or nullif(part->>'normalizedName','') is null
         or not exists (select 1 from public.players where id = (part->>'playerId')::bigint) then
        raise invalid_parameter_value;
      end if;
      previous_end := end_units;
      insert into public.lineup_unresolved_player_names (
        dedupe_key,source,source_url,tweet_id,raw_name,normalized_name,team_id,team_abbreviation,context_text,metadata
      ) values (
        'grouped-split:' || q.id || ':' || (original->>'hash') || ':' || start_units || ':' || end_units,
        q.source,q.source_url,q.tweet_id,literal,part->>'normalizedName',q.team_id,q.team_abbreviation,original_body,
        jsonb_build_object('groupedSplitParentId',q.id,'groupedSplitReceiptId',receipt,'splitSuggestedPlayerId',(part->>'playerId')::bigint,
          'captureKey',original->>'captureKey','primaryTweetId',original->>'originalId','sourceRole',original->>'role',
          'sourcePublishedAt',original->>'publishedAt','sourceHash',original->>'hash','occurrenceOnly',true,
          'reason','split_span_review','reviewKind','split_span_review','evidence',
          jsonb_build_object('start',start_units,'end',end_units,'text',literal,'origin','contextual_row'))
      ) returning id into child_id;
      child_ids := array_append(child_ids,child_id);
    end loop;
    outcome := jsonb_build_object('children',child_ids,'clears',0,'aliases',0);
    evidence := jsonb_build_object('original',original-'body','parts',p_payload->'parts','guards',p_guards);
    q.metadata := q.metadata || jsonb_build_object('groupedSplit',jsonb_build_object('receiptId',receipt,'children',child_ids));
  else
    if selected_player_id is null or selected_player_id <= 0 or current_season_id is null then raise invalid_parameter_value; end if;
    if p_operation = 'membership' then
      if q.team_id is null or camp_url is null or camp_url !~ '^https://([a-z0-9-]+\.)*nhl\.com(/|$)|^https://api-web\.nhle\.com(/|$)'
         or not exists (select 1 from public.players where id=selected_player_id) then raise invalid_parameter_value; end if;
      insert into public.tweet_player_memberships as known (player_id,team_id,season_id,membership_kind,source_url,verified_at,expires_at)
      values (selected_player_id,q.team_id,current_season_id,'camp',camp_url,now_at,now_at+interval '30 days')
      on conflict (player_id,team_id,season_id,membership_kind) do update
      set verified_at=greatest(known.verified_at,excluded.verified_at),expires_at=greatest(known.expires_at,excluded.expires_at)
      where known.source_url=excluded.source_url
      returning source_url into existing_url;
      if existing_url is null then
        raise exception using errcode='40001',message='This camp membership already has a different verified source.';
      end if;
      evidence := jsonb_build_object('playerId',selected_player_id,'teamId',q.team_id,'seasonId',current_season_id,'sourceUrl',camp_url);
      outcome := jsonb_build_object('membershipRecorded',true,'clears',0,'aliases',0);
    else
      if jsonb_typeof(profile) is distinct from 'object' or (profile->>'nhlId')::bigint is distinct from selected_player_id
         or profile->>'sourceUrl' is distinct from 'https://api-web.nhle.com/v1/player/'||selected_player_id||'/landing' then
        raise invalid_parameter_value;
      end if;
      previous_import_switch := current_setting('fhfh.alias_admin_import', true);
      perform set_config('fhfh.alias_admin_import','on',true);
      outcome := public.import_nhl_prospect_identity(profile,current_season_id) || jsonb_build_object('clears',0,'aliases',0);
      perform set_config('fhfh.alias_admin_import',coalesce(previous_import_switch,'off'),true);
      evidence := jsonb_build_object('playerId',selected_player_id,'sourceUrl',profile->>'sourceUrl','checkedAt',profile->>'checkedAt');
    end if;
    q.metadata := q.metadata || jsonb_build_object('advancedMembershipReceipt',receipt);
  end if;
  update public.lineup_unresolved_player_names set metadata=q.metadata, updated_at=clock_timestamp()
    where id=q.id and updated_at=q.updated_at returning updated_at into strict new_revision;
  insert into public.player_alias_review_advanced_receipts(id,queue_id,expected_revision,new_revision,actor_id,operation,evidence,outcome)
  values (receipt,q.id,p_expected_updated_at,new_revision,p_actor,p_operation,evidence,outcome);
  return outcome||jsonb_build_object('receiptId',receipt,'queueId',q.id,'revision',new_revision,'pending',true);
end;
$$;
revoke all on function public.alias_review_record_advanced(uuid,timestamptz,text,text,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.alias_review_record_advanced(uuid,timestamptz,text,text,jsonb,jsonb) to service_role;
commit;
