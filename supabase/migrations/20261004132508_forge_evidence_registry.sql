begin;
set lock_timeout = '5s';
set statement_timeout = '60s';

-- Keep capture access separate from existing Starter Board private functions.
create schema forge_evidence_internal;
revoke all on schema forge_evidence_internal from public,anon,authenticated,service_role;

-- Additive, private catalog namespaces. Existing snapshots and serving selectors
-- retain their contracts and indexes. All records inherit the mutation guard.
create unique index player_forecast_forge_evidence_identity_idx
  on public.player_forecast_source_observations(provider,dataset_key,entity_key)
  where provider='forge-evidence';
create index player_forecast_forge_evidence_packet_idx
  on public.player_forecast_source_observations((payload->>'game_id'),(payload->>'profile'),(payload->>'policy_cutoff_at'))
  where provider='forge-evidence' and dataset_key='forge-evidence-packet-v1';
create index player_forecast_forge_evidence_dataset_idx
  on public.player_forecast_source_observations((payload->>'dataset_id'),(payload->>'manifest_revision'))
  where provider='forge-evidence' and dataset_key='forge-evidence-dataset-v1';

-- All original issuance identities are retained, including incomplete snapshots.
-- Ordering matches the evidence selector: latest issuance, then smallest UUID.
create function forge_evidence_internal.derive_forge_t60_census_v1(p_game_id bigint,p_slate_date date,
  p_schedule_revision text,p_policy_cutoff_at timestamptz,p_scheduled_start_at timestamptz)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare revisions jsonb;
begin
  if p_game_id::text!~'^20[0-9]{2}02[0-9]{4}$' or p_slate_date is null
    or p_slate_date between date '2026-01-03' and date '2026-04-16'
    or coalesce(length(p_schedule_revision),0) not between 1 and 512
    or p_policy_cutoff_at is null or p_scheduled_start_at is null
    or p_policy_cutoff_at<>p_scheduled_start_at-interval '60 minutes' then
    raise exception using errcode='22023',message='FORGE_EVIDENCE_CENSUS_SCOPE_INVALID';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('revision_id',r.id,'issued_at',r.published_at,
    'information_cutoff_at',r.decision_as_of,'issuance_uncertainty_ms',0,'slate_date',r.slate_date,
    'input_snapshot_id',r.input_snapshot_id,'input_snapshot_hash',o.payload_hash,
    'complete',coalesce(o.provider='forge' and o.dataset_key='forge-run-inputs-v1'
      and o.entity_key=r.run_id::text and o.available_at<=r.published_at
      and o.payload->>'version'='forge-inputs-v1' and o.payload->>'runId'=r.run_id::text
      and o.payload->>'slateDate'=p_slate_date::text and r.slate_date=p_slate_date
      and o.payload->>'horizonGames'='1' and o.payload->>'replayClassification'='captured_live'
      and o.payload->>'decisionAsOf' is not null and (o.payload->>'decisionAsOf')::timestamptz=r.decision_as_of
      and r.decision_as_of<=r.published_at and o.payload->>'codeVersion'=r.payload->>'codeVersion'
      and coalesce(o.payload->>'outputHash','')~'^[a-f0-9]{64}$'
      and (o.payload->'gameIds' @> jsonb_build_array(p_game_id) or o.payload->'gameIds'='[]'::jsonb)
      and case when jsonb_typeof(o.payload->'reads')='array' then jsonb_array_length(o.payload->'reads') between 1 and 100
        and not exists(select 1 from jsonb_array_elements(o.payload->'reads') rd
          where coalesce(rd->>'failure','')<>'' or jsonb_typeof(rd->'result') is distinct from 'object'
            or coalesce(rd#>'{result,error}','null'::jsonb)<>'null'::jsonb)
        else false end
      and case when jsonb_typeof(r.payload->'players')='array' then jsonb_array_length(r.payload->'players')>0
        and not exists(select 1 from jsonb_array_elements(r.payload->'players') pl
          where pl->>'game_id' is distinct from p_game_id::text or pl->>'run_id' is distinct from r.run_id::text
            or pl->>'horizon_games' is distinct from '1' or coalesce(pl->>'player_id','')!~'^[1-9][0-9]*$')
        else false end,false)) order by r.published_at desc,r.id asc),'[]'::jsonb) into revisions
  from (select * from public.forge_game_revisions where game_id=p_game_id and published_at<p_policy_cutoff_at
    order by published_at desc,id asc limit 101) r
  left join public.player_forecast_source_observations o on o.id=r.input_snapshot_id;
  if jsonb_array_length(revisions)>100 then
    raise exception using errcode='54000',message='FORGE_EVIDENCE_CENSUS_REVISION_LIMIT';
  end if;
  return jsonb_build_object('version','forge-t60-census-v1','query_policy','latest_complete_before_t60_v1',
    'game_id',p_game_id,'slate_date',p_slate_date,'schedule_revision',p_schedule_revision,
    'policy_cutoff_at',p_policy_cutoff_at,'scheduled_start_at',p_scheduled_start_at,
    'expected_count',jsonb_array_length(revisions),'revisions',revisions,'serving_eligible',false);
end; $$;
revoke all on function forge_evidence_internal.derive_forge_t60_census_v1(bigint,date,text,timestamptz,timestamptz) from public,anon,authenticated;
grant execute on function forge_evidence_internal.derive_forge_t60_census_v1(bigint,date,text,timestamptz,timestamptz) to service_role;

create function forge_evidence_internal.validate_forge_evidence_record_v1() returns trigger
language plpgsql security invoker set search_path='' as $$
declare p jsonb:=new.payload; c jsonb; expected_version text; original public.player_forecast_source_observations;
  previous public.player_forecast_source_observations; census public.player_forecast_source_observations;
  derived_census jsonb; selected_revision text; label jsonb; reference jsonb; scope_range jsonb; candidate_count integer; game_date date;
begin
  if new.provider<>'forge-evidence' then return new; end if;
  expected_version:=case new.dataset_key
    when 'forge-evidence-packet-v1' then 'forge-evidence-commit-v1'
    when 'forge-evidence-dataset-v1' then 'forge-dataset-manifest-v1'
    when 'forge-evidence-use-v1' then 'forge-dataset-use-v1'
    when 'forge-evidence-attempt-v1' then 'forge-evidence-attempt-v1'
    when 'forge-evidence-visibility-v1' then 'forge-evidence-visibility-v1'
    when 'forge-evidence-source-v1' then 'forge-evidence-source-v1'
    when 'forge-evidence-run-v1' then 'forge-frozen-model-run-v1'
    when 'forge-evidence-aggregate-v1' then 'forge-aggregate-publication-v1'
    when 'forge-evidence-census-v1' then 'forge-t60-census-v1'
    when 'forge-evidence-outcome-v1' then 'forge-pp-label-snapshot-v1'
    when 'forge-evidence-comparison-v1' then 'forge-evidence-comparison-v1' end;
  if expected_version is null or p->>'version' is distinct from expected_version
    or new.metadata->>'serialized_payload' is null
    or (new.metadata->>'serialized_payload')::jsonb<>p
    or new.payload_hash<>encode(sha256(convert_to(new.metadata->>'serialized_payload','UTF8')),'hex')
    or coalesce((p->>'serving_eligible')::boolean,false) then
    raise exception using errcode='22023',message='FORGE_EVIDENCE_INVALID_RECORD';
  end if;
  if new.dataset_key='forge-evidence-source-v1' then
    if not (p ?& array['scope_id','source_key','provider','dataset_key','entity_key','source_url','source_scope','content_sha256','object_key','byte_count','fetch_started_at','fetch_received_at','completeness','evaluation_eligible','serving_eligible'])
      or p->>'completeness' is distinct from 'unqualified' or p->'evaluation_eligible' is distinct from 'false'::jsonb
      or p->'serving_eligible' is distinct from 'false'::jsonb
      or coalesce(p#>>'{source_scope,classification}','') not in ('public_hockey','non_game')
      or jsonb_typeof(p#>'{source_scope,slate_ranges}') is distinct from 'array'
      or coalesce(p->>'content_sha256','')!~'^[a-f0-9]{64}$'
      or p->>'object_key' is distinct from 'forge-evidence/v1/blobs/'||(p->>'content_sha256')
      or (p->>'byte_count')::bigint not between 1 and 62914560
      or (p->>'fetch_received_at')::timestamptz<(p->>'fetch_started_at')::timestamptz
      or not exists(select 1 from storage.objects where bucket_id='player-forecast-artifacts' and name=p->>'object_key'
        and (metadata->>'size')::bigint=(p->>'byte_count')::bigint) then
      raise exception using errcode='22023',message='FORGE_EVIDENCE_SOURCE_INVALID';
    end if;
    for scope_range in select value from jsonb_array_elements(p#>'{source_scope,slate_ranges}') loop
      if jsonb_array_length(scope_range)<>2 or (scope_range->>0)::date>(scope_range->>1)::date
        or (scope_range->>0)::date<=date '2026-04-16' and (scope_range->>1)::date>=date '2026-01-03' then
        raise exception using errcode='22023',message='FORGE_EVIDENCE_PROTECTED_SOURCE_RANGE';
      end if;
    end loop;
  end if;
  if new.dataset_key='forge-evidence-census-v1' then
    derived_census:=forge_evidence_internal.derive_forge_t60_census_v1((p->>'game_id')::bigint,(p->>'slate_date')::date,
      p->>'schedule_revision',(p->>'policy_cutoff_at')::timestamptz,(p->>'scheduled_start_at')::timestamptz);
    if p is distinct from derived_census or new.entity_key is distinct from new.payload_hash
      or new.available_at<(p->>'policy_cutoff_at')::timestamptz or new.available_at>=(p->>'scheduled_start_at')::timestamptz
      or not exists(select 1 from public.games g where g.id=(p->>'game_id')::bigint
        and g.date=(p->>'slate_date')::date and g."startTime"=(p->>'scheduled_start_at')::timestamptz) then
      raise exception using errcode='22023',message='FORGE_EVIDENCE_CENSUS_MISMATCH';
    end if;
  end if;
  if new.dataset_key='forge-evidence-aggregate-v1' then
    if not (p ?& array['aggregate_revision','content_sha256','object_key','byte_count','rows','publication_acknowledged_at','original_published_at','evaluation_eligible','serving_eligible'])
      or p->>'aggregate_revision' is distinct from new.entity_key
      or coalesce(p->>'content_sha256','')!~'^[a-f0-9]{64}$'
      or p->>'aggregate_revision' is distinct from p->>'content_sha256'
      or p->>'object_key' is distinct from 'forge-evidence/v1/blobs/'||(p->>'content_sha256')
      or jsonb_typeof(p->'byte_count') is distinct from 'number'
      or (p->>'byte_count')::bigint not between 1 and 62914560
      or coalesce(p->>'publication_acknowledged_at','')!~'(Z|[+-][0-9]{2}:[0-9]{2})$'
      or (p->>'publication_acknowledged_at')::timestamptz>new.available_at+interval '2 seconds'
      or p->'original_published_at' is distinct from 'null'::jsonb
      or p->'evaluation_eligible' is distinct from 'false'::jsonb
      or p->'serving_eligible' is distinct from 'false'::jsonb
      or jsonb_typeof(p->'rows') is distinct from 'array' or jsonb_array_length(p->'rows') not between 1 and 3
      or not exists(select 1 from storage.objects where bucket_id='player-forecast-artifacts' and name=p->>'object_key') then
      raise exception using errcode='22023',message='FORGE_EVIDENCE_AGGREGATE_INVALID';
    end if;
    for reference in select value from jsonb_array_elements(p->'rows') loop
      if not (reference ?& array['game_id','slate_date','ranking_row_hash','wide_row_hash'])
        or coalesce(reference->>'ranking_row_hash','')!~'^[a-f0-9]{64}$'
        or coalesce(reference->>'wide_row_hash','')!~'^[a-f0-9]{64}$'
        or jsonb_typeof(reference->'game_id') is distinct from 'number'
        or (reference->>'game_id')::bigint<=0
        or coalesce(reference->>'slate_date','')!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
        or (reference->>'slate_date')::date between date '2026-01-03' and date '2026-04-16' then
        raise exception using errcode='22023',message='FORGE_EVIDENCE_AGGREGATE_ROW_INVALID';
      end if;
    end loop;
  end if;
  if p ? 'slate_date' then
    game_date:=(p->>'slate_date')::date;
    if game_date between date '2026-01-03' and date '2026-04-16' then
      raise exception using errcode='22023',message='FORGE_EVIDENCE_PROTECTED_SLATE';
    end if;
  end if;
  if new.dataset_key='forge-evidence-packet-v1' then
    c:=p->'certificate'; candidate_count:=(c->'counts'->>'cutoff_candidate_count')::integer;
    if not (p ?& array['revision_id','packet_id','profile','slate_date','quality_grade','issued_at','policy_cutoff_at','scheduled_start_at','manifest_sha256','manifest_object_key','objects','certificate'])
      or not (c ?& array['version','profile','packet_id','revision_id','valid','quality_grade','evaluation_eligible','errors','deficiencies','counts'])
      or not ((c->'counts') ?& array['cutoff_candidate_count','mapped_count','opportunity_count','issued_pp_count','qualified_window_count','unconditional_count'])
      or p->>'revision_id' is distinct from new.entity_key or p->>'profile' is distinct from 'forge-pp-shot-t60-v1'
      or coalesce(p->>'packet_id','')!~'^[a-f0-9]{64}$' or coalesce(p->>'revision_id','')!~'^[a-f0-9]{64}$'
      or coalesce(p->>'manifest_sha256','')!~'^[a-f0-9]{64}$'
      or c->>'version' is distinct from 'forge-evidence-certificate-v1' or c->>'profile' is distinct from p->>'profile'
      or c->>'packet_id' is distinct from p->>'packet_id' or c->>'revision_id' is distinct from p->>'revision_id'
      or (c->>'valid')::boolean is distinct from true or jsonb_array_length(c->'errors')<>0
      or c->>'quality_grade' is distinct from p->>'quality_grade'
      or p->>'quality_grade' not in ('A','B','C','F')
      or not ((p->>'issued_at')::timestamptz<(p->>'policy_cutoff_at')::timestamptz
        and (p->>'policy_cutoff_at')::timestamptz=(p->>'scheduled_start_at')::timestamptz-interval '60 minutes')
      or candidate_count is null or candidate_count not between 1 and 200
      or (c->'counts'->>'mapped_count')::integer not between 0 and candidate_count
      or (c->'counts'->>'opportunity_count')::integer not between 0 and (c->'counts'->>'mapped_count')::integer
      or (c->'counts'->>'issued_pp_count')::integer not between 0 and (c->'counts'->>'opportunity_count')::integer
      or (c->'counts'->>'qualified_window_count')::integer not between 0 and (c->'counts'->>'opportunity_count')::integer
      or (c->'counts'->>'unconditional_count')::integer not between 0 and (c->'counts'->>'opportunity_count')::integer
      or ((c->>'evaluation_eligible')::boolean and (p->>'quality_grade' not in ('A','B') or jsonb_array_length(c->'deficiencies')<>0)) then
      raise exception using errcode='22023',message='FORGE_EVIDENCE_INVALID_PACKET_CERTIFICATE';
    end if;
    if p->>'quality_grade'<>'F' then
      select * into original from public.player_forecast_source_observations where id=(p->>'input_snapshot_id')::uuid
        and provider='forge' and dataset_key='forge-run-inputs-v1' and payload_hash=p->>'input_snapshot_hash';
      if original.id is null or original.available_at>(p->>'issued_at')::timestamptz
        or original.payload->>'version'<>'forge-inputs-v1'
        or original.payload->>'outputHash' is distinct from p->>'output_hash'
        or not exists(select 1 from public.forge_game_revisions r where r.id=(p->>'forecast_revision_id')::uuid
          and r.input_snapshot_id=original.id and r.game_id=(p->>'game_id')::bigint
          and r.published_at=(p->>'issued_at')::timestamptz) then
        raise exception using errcode='22023',message='FORGE_EVIDENCE_ORIGINAL_ISSUANCE_MISSING';
      end if;
    end if;
    if p->>'quality_grade' in ('A','B') and (c->>'evaluation_eligible')::boolean then
      reference:=p->'census_observation_ref';
      select * into census from public.player_forecast_source_observations o
        where o.id=(reference->>'id')::uuid and o.provider='forge-evidence' and o.dataset_key='forge-evidence-census-v1'
          and reference->>'provider'=o.provider and reference->>'dataset_key'=o.dataset_key
          and reference->>'entity_key'=o.entity_key and reference->>'payload_hash'=o.payload_hash
          and (reference->>'available_at')::timestamptz=o.available_at;
      if census.id is null or census.available_at<(p->>'policy_cutoff_at')::timestamptz
        or census.available_at>=(p->>'scheduled_start_at')::timestamptz
        or census.payload->>'game_id' is distinct from p->>'game_id'
        or census.payload->>'slate_date' is distinct from p->>'slate_date'
        or census.payload->>'schedule_revision' is distinct from p->>'schedule_revision'
        or (census.payload->>'policy_cutoff_at')::timestamptz is distinct from (p->>'policy_cutoff_at')::timestamptz
        or (census.payload->>'scheduled_start_at')::timestamptz is distinct from (p->>'scheduled_start_at')::timestamptz then
        raise exception using errcode='22023',message='FORGE_EVIDENCE_CENSUS_OBSERVATION_MISMATCH';
      end if;
      derived_census:=forge_evidence_internal.derive_forge_t60_census_v1((p->>'game_id')::bigint,(p->>'slate_date')::date,
        p->>'schedule_revision',(p->>'policy_cutoff_at')::timestamptz,(p->>'scheduled_start_at')::timestamptz);
      if census.payload is distinct from derived_census then
        raise exception using errcode='22023',message='FORGE_EVIDENCE_CENSUS_STALE';
      end if;
      select rev->>'revision_id' into selected_revision from jsonb_array_elements(census.payload->'revisions') with ordinality item(rev,ordinal)
        where (rev->>'complete')::boolean and (rev->>'information_cutoff_at')::timestamptz<=(rev->>'issued_at')::timestamptz
          and (p->>'policy_cutoff_at')::timestamptz-(rev->>'information_cutoff_at')::timestamptz<=interval '24 hours'
        order by ordinal limit 1;
      if selected_revision is null or selected_revision is distinct from p->>'forecast_revision_id'
        or selected_revision is distinct from p->>'census_selection' then
        raise exception using errcode='22023',message='FORGE_EVIDENCE_CENSUS_SELECTION_MISMATCH';
      end if;
      if jsonb_array_length(p->'source_observation_refs')<4 then
        raise exception using errcode='22023',message='FORGE_EVIDENCE_PUBLICATION_PROOF_MISSING';
      end if;
      for reference in select value from jsonb_array_elements(p->'source_observation_refs') loop
        if not exists(select 1 from public.player_forecast_source_observations o where o.id=(reference->>'id')::uuid
          and o.provider=reference->>'provider' and o.dataset_key=reference->>'dataset_key' and o.entity_key=reference->>'entity_key'
          and o.payload_hash=reference->>'payload_hash' and o.available_at=(reference->>'available_at')::timestamptz
          and o.available_at<=(p->>'policy_cutoff_at')::timestamptz) then
          raise exception using errcode='22023',message='FORGE_EVIDENCE_PUBLICATION_PROOF_MISMATCH';
        end if;
      end loop;
    end if;
    if p->>'supersedes_revision_id' is not null then
      select * into previous from public.player_forecast_source_observations where provider='forge-evidence'
        and dataset_key=new.dataset_key and entity_key=p->>'supersedes_revision_id';
      if previous.id is null or previous.payload->>'packet_id'<>p->>'packet_id' or previous.entity_key=new.entity_key then
        raise exception using errcode='22023',message='FORGE_EVIDENCE_INVALID_SUPERSESSION';
      end if;
    end if;
    if p->>'manifest_object_key'<> 'forge-evidence/v1/manifests/'||(p->>'manifest_sha256')||'.json'
      or jsonb_array_length(p->'objects') not between 1 and 256 then
      raise exception using errcode='22023',message='FORGE_EVIDENCE_INVALID_OBJECTS';
    end if;
    for reference in select value from jsonb_array_elements(p->'objects') loop
      if reference->>'object_key'<>'forge-evidence/v1/blobs/'||(reference->>'sha256')
        or coalesce(reference->>'sha256','')!~'^[a-f0-9]{64}$'
        or not exists(select 1 from storage.objects where bucket_id='player-forecast-artifacts' and name=reference->>'object_key') then
        raise exception using errcode='22023',message='FORGE_EVIDENCE_PARTIAL_OBJECT_PUBLICATION';
      end if;
    end loop;
    if not exists(select 1 from storage.objects where bucket_id='player-forecast-artifacts' and name=p->>'manifest_object_key') then
      raise exception using errcode='22023',message='FORGE_EVIDENCE_MANIFEST_NOT_PUBLISHED';
    end if;
  elsif new.dataset_key='forge-evidence-dataset-v1' then
    if not (p ?& array['dataset_id','manifest_revision','packet_revisions','source_datasets','files','source_scope','declaration','protected_inclusive','previous_use','allowed_uses'])
      or coalesce(p->>'dataset_id','')='' or coalesce(p->>'manifest_revision','')!~'^[a-f0-9]{64}$'
      or p->>'checkpoint_policy' is distinct from 'pregame_t60_v1' or p->>'population_policy' is distinct from 'cutoff_roster_candidates_v1'
      or p->>'declaration' not in ('engineering','training','validation','test','limited_analysis')
      or new.entity_key<>(p->>'dataset_id')||':'||(p->>'manifest_revision')
      or jsonb_array_length(p->'packet_revisions') not between 0 and 10000
      or jsonb_array_length(p->'source_datasets') not between 0 and 20
      or jsonb_array_length(p->'packet_revisions')+jsonb_array_length(p->'source_datasets')=0
      or jsonb_array_length(p->'files') not between 1 and 256
      or jsonb_array_length(p->'source_scope')<>jsonb_array_length(p->'files')
      or not ((p->'allowed_uses') ? (p->>'declaration'))
      or p->'protected_inclusive' is distinct from '["2026-01-03","2026-04-16"]'::jsonb then
      raise exception using errcode='22023',message='FORGE_EVIDENCE_INVALID_DATASET';
    end if;
    for reference in select value from jsonb_array_elements(p->'source_scope') loop
      if not (reference ?& array['path','classification','slate_ranges'])
        or coalesce(reference->>'classification','') not in ('public_hockey','non_game','engineering_fixture')
        or jsonb_typeof(reference->'slate_ranges') is distinct from 'array'
        or jsonb_array_length(reference->'slate_ranges')>20
        or (reference->>'classification'='public_hockey' and jsonb_array_length(reference->'slate_ranges')=0)
        or (reference->>'classification'='engineering_fixture' and p->>'declaration'<>'engineering')
        or (select count(*) from jsonb_array_elements(p->'files') f where f->>'path'=reference->>'path')<>1
        or (select count(*) from jsonb_array_elements(p->'source_scope') s where s->>'path'=reference->>'path')<>1 then
        raise exception using errcode='22023',message='FORGE_EVIDENCE_INVALID_SOURCE_SCOPE';
      end if;
      for scope_range in select value from jsonb_array_elements(reference->'slate_ranges') loop
        if jsonb_typeof(scope_range) is distinct from 'array' or jsonb_array_length(scope_range)<>2
          or coalesce(scope_range->>0,'')!~'^\d{4}-\d{2}-\d{2}$' or coalesce(scope_range->>1,'')!~'^\d{4}-\d{2}-\d{2}$'
          or (scope_range->>0)::date>(scope_range->>1)::date
          or ((scope_range->>0)::date<=date '2026-04-16' and (scope_range->>1)::date>=date '2026-01-03') then
          raise exception using errcode='22023',message='FORGE_EVIDENCE_PROTECTED_SOURCE_SCOPE';
        end if;
      end loop;
    end loop;
    for reference in select value from jsonb_array_elements(p->'packet_revisions') loop
      if (reference->>'slate_date')::date between date '2026-01-03' and date '2026-04-16'
        or (p->>'declaration'='test' and (reference->>'season_id')::bigint=20252026)
        or not exists(select 1 from public.player_forecast_source_observations o where o.provider='forge-evidence'
          and o.dataset_key='forge-evidence-packet-v1' and o.entity_key=reference->>'revision_id'
          and o.payload->>'packet_id'=reference->>'packet_id' and o.payload->>'game_id'=reference->>'game_id'
          and o.payload->>'slate_date'=reference->>'slate_date' and o.payload->>'manifest_sha256'=reference->>'manifest_sha256'
          and (p->>'declaration' in ('engineering','limited_analysis','training') or (o.payload->'certificate'->>'evaluation_eligible')::boolean)) then
        raise exception using errcode='22023',message='FORGE_EVIDENCE_DATASET_UNQUALIFIED';
      end if;
    end loop;
    for reference in select value from jsonb_array_elements(p->'source_datasets') loop
      if not (reference ?& array['dataset_id','start','end','quality_grade','allowed_uses','manifest_ref','season_id','sample_count','sample_selection'])
        or p->>'declaration' not in ('training','limited_analysis') or reference->>'quality_grade' is distinct from 'C'
        or reference->>'sample_selection' is distinct from 'declared_historical_source'
        or not ((reference->'allowed_uses') ? (p->>'declaration'))
        or (reference->>'start')::date>(reference->>'end')::date
        or ((reference->>'start')::date<=date '2026-04-16' and (reference->>'end')::date>=date '2026-01-03') then
        raise exception using errcode='22023',message='FORGE_EVIDENCE_HISTORICAL_SOURCE_USE';
      end if;
    end loop;
    for reference in select value from jsonb_array_elements(p->'previous_use') loop
      if (reference->>'start')::date>(reference->>'end')::date
        or ((reference->>'start')::date<=date '2026-04-16' and (reference->>'end')::date>=date '2026-01-03') then
        raise exception using errcode='22023',message='FORGE_EVIDENCE_PROTECTED_DATASET_RANGE';
      end if;
    end loop;
    for reference in select value from jsonb_array_elements(p->'files') loop
      if coalesce(reference->>'sha256','')!~'^[a-f0-9]{64}$' or not exists(select 1 from storage.objects
        where bucket_id='player-forecast-artifacts' and name='forge-evidence/v1/blobs/'||(reference->>'sha256')) then
        raise exception using errcode='22023',message='FORGE_EVIDENCE_DATASET_OBJECT_MISSING';
      end if;
    end loop;
    if p->>'supersedes_manifest_revision' is not null and not exists(select 1 from public.player_forecast_source_observations
      where provider='forge-evidence' and dataset_key='forge-evidence-dataset-v1'
        and entity_key=(p->>'dataset_id')||':'||(p->>'supersedes_manifest_revision')
        and entity_key<>new.entity_key) then
      raise exception using errcode='22023',message='FORGE_EVIDENCE_DATASET_SUPERSESSION_MISSING';
    end if;
  elsif new.dataset_key='forge-evidence-use-v1' then
    if not exists(select 1 from public.player_forecast_source_observations o where provider='forge-evidence'
      and dataset_key='forge-evidence-dataset-v1' and entity_key=(p->>'dataset_id')||':'||(p->>'manifest_revision')
      and o.payload->>'declaration'=p->>'purpose') then
      raise exception using errcode='22023',message='FORGE_EVIDENCE_UNREGISTERED_DATASET_USE';
    end if;
  end if;
  return new;
end; $$;
revoke all on function forge_evidence_internal.validate_forge_evidence_record_v1() from public,anon,authenticated,service_role;
create trigger player_forecast_forge_evidence_validation before insert on public.player_forecast_source_observations
  for each row execute function forge_evidence_internal.validate_forge_evidence_record_v1();

create function public.forge_evidence_storage_bytes_v1() returns bigint
language sql stable security invoker set search_path='' as $$
  select coalesce(sum((metadata->>'size')::bigint),0)::bigint from storage.objects
    where bucket_id='player-forecast-artifacts' and name like 'forge-evidence/v1/%'
$$;
revoke all on function public.forge_evidence_storage_bytes_v1() from public,anon,authenticated;
grant execute on function public.forge_evidence_storage_bytes_v1() to service_role;

create function public.register_forge_evidence_v1(p_dataset_key text,p_entity_key text,p_payload_text text,p_payload_hash text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare contents jsonb; record public.player_forecast_source_observations; published timestamptz;
begin
  if octet_length(p_payload_text)>524288 or p_payload_hash!~'^[a-f0-9]{64}$'
    or p_payload_hash<>encode(sha256(convert_to(p_payload_text,'UTF8')),'hex')
    or length(p_entity_key) not between 1 and 512 then
    raise exception using errcode='22023',message='FORGE_EVIDENCE_CONTENT_HASH_MISMATCH';
  end if;
  contents:=p_payload_text::jsonb;
  perform pg_advisory_xact_lock(hashtextextended('forge-evidence:'||p_dataset_key||':'||p_entity_key,0));
  select * into record from public.player_forecast_source_observations where provider='forge-evidence'
    and dataset_key=p_dataset_key and entity_key=p_entity_key;
  if record.id is not null then
    if record.payload_hash<>p_payload_hash or record.payload<>contents then
      raise exception using errcode='23505',message='FORGE_EVIDENCE_IMMUTABLE_IDENTITY_CONFLICT';
    end if;
  else
    if public.forge_evidence_storage_bytes_v1()>10737418240 then
      raise exception using errcode='54000',message='FORGE_EVIDENCE_ALLOCATION_REVIEW_REQUIRED';
    end if;
    published:=clock_timestamp();
    insert into public.player_forecast_source_observations(provider,dataset_key,entity_kind,entity_key,
      observed_at,available_at,payload_hash,payload,metadata)
      values('forge-evidence',p_dataset_key,'private_evidence',p_entity_key,published,published,p_payload_hash,contents,
        jsonb_build_object('serialized_payload',p_payload_text)) returning * into record;
  end if;
  return jsonb_build_object('id',record.id,'dataset_key',record.dataset_key,'entity_key',record.entity_key,
    'payload_hash',record.payload_hash,'available_at',record.available_at);
end; $$;
revoke all on function public.register_forge_evidence_v1(text,text,text,text) from public,anon,authenticated;
grant execute on function public.register_forge_evidence_v1(text,text,text,text) to service_role;

create function public.capture_forge_t60_census_v1(p_game_id bigint,p_slate_date date,p_schedule_revision text,
  p_policy_cutoff_at timestamptz,p_scheduled_start_at timestamptz) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare payload jsonb; serialized text; receipt jsonb;
begin
  if clock_timestamp()<p_policy_cutoff_at or clock_timestamp()>=p_scheduled_start_at then
    raise exception using errcode='22023',message='FORGE_EVIDENCE_CENSUS_CAPTURE_WINDOW';
  end if;
  payload:=forge_evidence_internal.derive_forge_t60_census_v1(p_game_id,p_slate_date,p_schedule_revision,p_policy_cutoff_at,p_scheduled_start_at);
  serialized:=payload::text;
  receipt:=public.register_forge_evidence_v1('forge-evidence-census-v1',encode(sha256(convert_to(serialized,'UTF8')),'hex'),
    serialized,encode(sha256(convert_to(serialized,'UTF8')),'hex'));
  return jsonb_build_object('observation',receipt||jsonb_build_object('provider','forge-evidence'),
    'payload',payload,'serialized_payload',serialized);
end; $$;
revoke all on function public.capture_forge_t60_census_v1(bigint,date,text,timestamptz,timestamptz) from public,anon,authenticated;
grant execute on function public.capture_forge_t60_census_v1(bigint,date,text,timestamptz,timestamptz) to service_role;
commit;
