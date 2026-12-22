begin;
set lock_timeout='5s';
set statement_timeout='60s';
grant usage on schema forge_evidence_internal to service_role;

-- One private operational ledger, shared by every coordinator. Immutable intent,
-- tickets and results remain in the existing observation registry.
create table forge_evidence_internal.forge_evidence_canary_scopes (
  scope_id uuid primary key, intent_text text not null, intent_hash text not null,
  intent jsonb not null, state text not null check(state in ('active','closed')),
  revision bigint not null default 1, counters jsonb not null,
  actual_catalog_row_writes bigint not null default 0,
  actual_control_row_writes bigint not null default 1,
  created_at timestamptz not null default clock_timestamp(), closed_at timestamptz,
  close_reason text, census_id uuid
);
revoke all on forge_evidence_internal.forge_evidence_canary_scopes from public,anon,authenticated,service_role;
grant select,insert,update on forge_evidence_internal.forge_evidence_canary_scopes to service_role;

create function forge_evidence_internal.guard_forge_evidence_canary_scope_v1() returns trigger
language plpgsql security invoker set search_path='' as $$
declare k text;
begin
  if tg_op='DELETE' then raise exception 'FORGE_CANARY_SCOPE_IMMUTABLE'; end if;
  if tg_op='UPDATE' then
    if new.scope_id<>old.scope_id or new.intent_text<>old.intent_text or new.intent_hash<>old.intent_hash
      or new.intent<>old.intent or new.created_at<>old.created_at or old.state='closed' and new.state<>'closed'
      or new.revision<old.revision or new.actual_catalog_row_writes<old.actual_catalog_row_writes
      or old.census_id is not null and new.census_id is distinct from old.census_id then
      raise exception 'FORGE_CANARY_SCOPE_IMMUTABLE';
    end if;
    for k in select jsonb_object_keys(old.counters) loop
      if coalesce((new.counters->>k)::bigint,-1)<(old.counters->>k)::bigint then
        raise exception 'FORGE_CANARY_COUNTER_REFUND_FORBIDDEN';
      end if;
    end loop;
    new.actual_control_row_writes:=old.actual_control_row_writes+1;
  end if;
  return new;
end; $$;
create trigger forge_evidence_canary_scope_guard before update or delete on forge_evidence_internal.forge_evidence_canary_scopes
for each row execute function forge_evidence_internal.guard_forge_evidence_canary_scope_v1();

create function forge_evidence_internal.forge_evidence_canary_state_v1(p_scope_id uuid) returns jsonb
language sql security invoker set search_path='' as $$
  select jsonb_build_object('scope_id',s.scope_id,'intent_hash',s.intent_hash,'intent',s.intent,
    'state',case when s.state='active' and clock_timestamp()>=(s.intent->>'expires_at')::timestamptz then 'expired' else s.state end,
    'revision',s.revision,'counters',s.counters||jsonb_build_object('total',
      (s.counters->>'read')::bigint+(s.counters->>'rpc')::bigint+(s.counters->>'upload')::bigint,
      'wall_ms',greatest(0,floor(extract(epoch from (coalesce(s.closed_at,clock_timestamp())-(s.intent->>'activation_at')::timestamptz))*1000)::bigint)),
    'actual_catalog_row_writes',s.actual_catalog_row_writes,'actual_control_row_writes',s.actual_control_row_writes,
    'census_id',s.census_id,'close_reason',s.close_reason)
  from forge_evidence_internal.forge_evidence_canary_scopes s where s.scope_id=p_scope_id
$$;

-- Refusals are values, so accounting survives them. Even requests refused after
-- exhaustion increment actual RPC/control overhead. Reserved work is never refunded.
create function forge_evidence_internal.charge_forge_evidence_canary_v1(p_scope_id uuid,p_intent_hash text,p_extra jsonb,
  p_allow_inactive boolean default false,p_payload_bytes bigint default 0) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare s forge_evidence_internal.forge_evidence_canary_scopes; c jsonb; k text; v bigint; reason text; payload_bound bigint;
begin
  select * into s from forge_evidence_internal.forge_evidence_canary_scopes where scope_id=p_scope_id for update;
  if not found then return jsonb_build_object('admitted',false,'error','FORGE_CANARY_SCOPE_MISSING'); end if;
  if not p_allow_inactive then perform 1 from public.games where id=(s.intent->>'game_id')::bigint for share; end if;
  payload_bound:=2*octet_length(s.intent_text)+65536+greatest(0,p_payload_bytes);
  c:=s.counters;
  for k in select unnest(array['read','rpc','write','upload','bytes','catalog_row_writes','control_row_writes']) loop
    v:=coalesce((p_extra->>k)::bigint,0)+case when k in ('rpc','write','control_row_writes') then 1 when k='bytes' then payload_bound else 0 end;
    if v<0 then return jsonb_build_object('admitted',false,'error','FORGE_CANARY_COST_INVALID'); end if;
    c:=jsonb_set(c,array[k],to_jsonb((c->>k)::bigint+v));
  end loop;
  if s.intent_hash is distinct from p_intent_hash then reason:='FORGE_CANARY_INTENT_CONFLICT';
  elsif not p_allow_inactive and (s.state<>'active' or clock_timestamp()>=(s.intent->>'expires_at')::timestamptz
    or clock_timestamp()<(s.intent->>'activation_at')::timestamptz
    or extract(epoch from (clock_timestamp()-(s.intent->>'activation_at')::timestamptz))*1000>(s.intent#>>'{limits,wall_ms}')::bigint) then
    reason:='FORGE_CANARY_INACTIVE';
  elsif not p_allow_inactive and not exists(select 1 from public.games g where g.id=(s.intent->>'game_id')::bigint
    and g.date=(s.intent->>'slate_date')::date and g."startTime"=(s.intent->>'scheduled_start_at')::timestamptz) then
    reason:='FORGE_CANARY_SCHEDULE_CHANGED';
  end if;
  for k in select jsonb_object_keys(c) loop
    if (c->>k)::bigint>(s.intent->'limits'->>k)::bigint then reason:=coalesce(reason,'FORGE_CANARY_BUDGET_EXHAUSTED'); end if;
  end loop;
  if (c->>'read')::bigint+(c->>'rpc')::bigint+(c->>'upload')::bigint>(s.intent#>>'{limits,total}')::bigint then
    reason:=coalesce(reason,'FORGE_CANARY_BUDGET_EXHAUSTED');
  end if;
  -- On refusal charge only actual request overhead; proposed work never ran.
  if reason is not null then
    c:=s.counters;
    for k in select unnest(array['rpc','write','control_row_writes','bytes']) loop
      c:=jsonb_set(c,array[k],to_jsonb((c->>k)::bigint+case when k='bytes' then payload_bound else 1 end));
    end loop;
  end if;
  update forge_evidence_internal.forge_evidence_canary_scopes set counters=c,revision=revision+1 where scope_id=p_scope_id;
  return forge_evidence_internal.forge_evidence_canary_state_v1(p_scope_id)||jsonb_build_object('admitted',reason is null,'error',reason);
end; $$;

create function forge_evidence_internal.append_forge_evidence_canary_attempt_v1(p_scope_id uuid,p_key text,p_payload jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare contents text:= (p_payload||jsonb_build_object('version','forge-evidence-attempt-v1','scope_id',p_scope_id,'serving_eligible',false))::text; r jsonb;
begin
  r:=public.register_forge_evidence_v1('forge-evidence-attempt-v1',p_scope_id::text||':'||p_key,contents,encode(sha256(convert_to(contents,'UTF8')),'hex'));
  return r||jsonb_build_object('payload',contents::jsonb);
end; $$;

create function forge_evidence_internal.model_players_forge_evidence_canary_v1(p_intent jsonb)
returns jsonb language sql immutable security invoker set search_path='' as $$
  select case when p_intent ? 'candidate_identities' then
    (select coalesce(jsonb_agg(identity->'model_player_id') filter(where identity->'model_player_id'<>'null'::jsonb),'[]'::jsonb)
      from jsonb_array_elements(p_intent->'candidate_identities') identity)
    else p_intent->'candidate_player_ids' end;
$$;

create function public.begin_forge_evidence_canary_v1(p_scope_id uuid,p_intent_text text,p_intent_hash text,p_expected_scope_id uuid default null)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare i jsonb; prior forge_evidence_internal.forge_evidence_canary_scopes; k text; entry jsonb; c jsonb;
begin
  perform pg_advisory_xact_lock(hashtextextended('forge-evidence-canary-global-v1',0));
  if exists(select 1 from forge_evidence_internal.forge_evidence_canary_scopes where scope_id=p_scope_id) then
    c:=forge_evidence_internal.charge_forge_evidence_canary_v1(p_scope_id,p_intent_hash,'{}',true);
    if (select intent_text from forge_evidence_internal.forge_evidence_canary_scopes where scope_id=p_scope_id) is distinct from p_intent_text
      or p_intent_hash is distinct from encode(sha256(convert_to(p_intent_text,'UTF8')),'hex') then
      return c||'{"admitted":false,"error":"FORGE_CANARY_INTENT_CONFLICT"}'::jsonb;
    end if;
    return c;
  end if;
  i:=p_intent_text::jsonb;
  if p_scope_id is null or octet_length(p_intent_text)>524288 or p_intent_hash!~'^[a-f0-9]{64}$'
    or p_intent_hash<>encode(sha256(convert_to(p_intent_text,'UTF8')),'hex')
    or not(i ?& array['version','game_id','slate_date','schedule_revision','scheduled_start_at','policy_cutoff_at','activation_at','expires_at','candidate_player_ids','source_keys','historical_sources','limits'])
    or i->>'version' is distinct from 'forge-evidence-canary-intent-v1'
    or (i->>'game_id')::text!~'^20[0-9]{2}02[0-9]{4}$'
    or (i->>'slate_date')::date between date '2026-01-03' and date '2026-04-16'
    or coalesce(length(i->>'schedule_revision'),0) not between 1 and 512
    or (i->>'policy_cutoff_at')::timestamptz is distinct from (i->>'scheduled_start_at')::timestamptz-interval '60 minutes'
    or (i->>'activation_at')::timestamptz>clock_timestamp() or (i->>'expires_at')::timestamptz<=clock_timestamp()
    or (i->>'expires_at')::timestamptz>(i->>'scheduled_start_at')::timestamptz
    or jsonb_typeof(i->'candidate_player_ids') is distinct from 'array' or jsonb_array_length(i->'candidate_player_ids') not between 1 and 200
    or exists(select 1 from jsonb_array_elements_text(i->'candidate_player_ids') v where v!~'^[1-9][0-9]*$')
    or (select count(*)<>count(distinct value) from jsonb_array_elements(i->'candidate_player_ids'))
    or jsonb_typeof(i->'source_keys') is distinct from 'array' or jsonb_typeof(i->'historical_sources') is distinct from 'array'
    or not exists(select 1 from public.games g where g.id=(i->>'game_id')::bigint and g.date=(i->>'slate_date')::date
      and g."startTime"=(i->>'scheduled_start_at')::timestamptz) then
    return jsonb_build_object('admitted',false,'error','FORGE_CANARY_INTENT_INVALID');
  end if;
  for k in select unnest(array['read','rpc','write','upload','total','bytes','wall_ms','catalog_row_writes','control_row_writes']) loop
    if coalesce(i->'limits'->>k,'')!~'^[0-9]+$' then return jsonb_build_object('admitted',false,'error','FORGE_CANARY_LIMIT_INVALID'); end if;
  end loop;
  for entry in select value from jsonb_array_elements(i->'historical_sources') loop
    if not (entry ?& array['dataset_id','start','end','season_id','sample_count','sample_selection'])
      or entry->>'sample_selection'<>'declared_historical_source' or (entry->>'sample_count')::bigint<=0
      or (entry->>'start')::date>(entry->>'end')::date
      or (entry->>'start')::date<=date '2026-04-16' and (entry->>'end')::date>=date '2026-01-03' then
      return jsonb_build_object('admitted',false,'error','FORGE_CANARY_HISTORICAL_SCOPE_INVALID');
    end if;
  end loop;
  if i ? 'candidate_identities' then
    if jsonb_typeof(i->'candidate_identities') is distinct from 'array'
      or jsonb_array_length(i->'candidate_identities')<>jsonb_array_length(i->'candidate_player_ids')
      or exists(select 1 from jsonb_array_elements(i->'candidate_identities') identity
        where not(identity ?& array['nhl_player_id','canonical_player_id','model_player_id'])
          or not(i->'candidate_player_ids' @> jsonb_build_array(identity->'nhl_player_id'))
          or identity->'canonical_player_id'<>'null'::jsonb and (jsonb_typeof(identity->'canonical_player_id')<>'number' or coalesce(identity->>'canonical_player_id','')!~'^[1-9][0-9]*$')
          or identity->'model_player_id'<>'null'::jsonb and (jsonb_typeof(identity->'model_player_id')<>'number' or coalesce(identity->>'model_player_id','')!~'^[1-9][0-9]*$'))
      or (select count(*)<>count(distinct identity->'nhl_player_id') from jsonb_array_elements(i->'candidate_identities') identity)
      or (select count(*)<>count(distinct identity->'canonical_player_id') from jsonb_array_elements(i->'candidate_identities') identity where identity->'canonical_player_id'<>'null'::jsonb)
      or (select count(*)<>count(distinct identity->'model_player_id') from jsonb_array_elements(i->'candidate_identities') identity where identity->'model_player_id'<>'null'::jsonb) then
      return jsonb_build_object('admitted',false,'error','FORGE_CANARY_IDENTITIES_INVALID');
    end if;
  end if;
  if i ? 'population_clubs' then
    if not(i ? 'candidate_identities') or jsonb_typeof(i->'population_clubs') is distinct from 'array'
      or jsonb_array_length(i->'population_clubs')<>2
      or exists(select 1 from jsonb_array_elements(i->'population_clubs') club
        where coalesce(club->>'club_abbrev','')!~'^[A-Z]{2,3}$' or coalesce(club->>'team_id','')!~'^[1-9][0-9]*$')
      or (select count(distinct club->'team_id')<>2 or count(distinct club->'club_abbrev')<>2 from jsonb_array_elements(i->'population_clubs') club)
      or not exists(select 1 from public.games g where g.id=(i->>'game_id')::bigint
        and i->'population_clubs' @> jsonb_build_array(jsonb_build_object('team_id',g."homeTeamId"))
        and i->'population_clubs' @> jsonb_build_array(jsonb_build_object('team_id',g."awayTeamId"))) then
      return jsonb_build_object('admitted',false,'error','FORGE_CANARY_POPULATION_CLUBS_INVALID');
    end if;
  end if;
  for entry in select value from jsonb_array_elements(coalesce(i->'sources','[]'::jsonb)) loop
    if not(i->'source_keys' ? (entry->>'source_key')) then
      return jsonb_build_object('admitted',false,'error','FORGE_CANARY_SOURCE_SCOPE_INVALID');
    end if;
    if entry ? 'roster' then
      if entry->>'url' is distinct from 'https://api-web.nhle.com/v1/roster/'||(entry#>>'{roster,club_abbrev}')||'/'||(entry#>>'{roster,season_id}')
        or entry->>'provider' is distinct from 'nhl' or entry->>'dataset_key' is distinct from 'roster'
        or entry#>>'{roster,season_id}' is distinct from (substring(i->>'game_id',1,4)::integer*10000+substring(i->>'game_id',1,4)::integer+1)::text
        or not(coalesce(i->'population_clubs','[]'::jsonb) @> jsonb_build_array(jsonb_build_object('team_id',entry#>'{roster,team_id}','club_abbrev',entry#>'{roster,club_abbrev}')))
        or entry#>>'{scope,classification}' is distinct from 'public_hockey'
        or entry#>'{scope,slate_ranges}' is distinct from jsonb_build_array(jsonb_build_array(i->>'slate_date',i->>'slate_date')) then
        return jsonb_build_object('admitted',false,'error','FORGE_CANARY_ROSTER_SOURCE_INVALID');
      end if;
    elsif coalesce(entry->>'url',entry->>'source_url','')!~'^https://api-web\.nhle\.com/v1/gamecenter/20[0-9]{2}02[0-9]{4}/(boxscore|play-by-play|landing)$' then
      return jsonb_build_object('admitted',false,'error','FORGE_CANARY_SOURCE_SCOPE_INVALID');
    end if;
  end loop;
  if exists(select 1 from jsonb_array_elements(coalesce(i->'population_clubs','[]'::jsonb)) club
    where (select count(*) from jsonb_array_elements(coalesce(i->'sources','[]'::jsonb)) src where src#>'{roster,team_id}'=club->'team_id')<>1) then
    return jsonb_build_object('admitted',false,'error','FORGE_CANARY_ROSTER_SOURCE_INVALID');
  end if;
  if i ? 'aggregate_rows' then
    if jsonb_typeof(i->'aggregate_rows') is distinct from 'array' or jsonb_array_length(i->'aggregate_rows')>600
      or exists(select 1 from jsonb_array_elements(i->'aggregate_rows') row_key
        where not(forge_evidence_internal.model_players_forge_evidence_canary_v1(i) @> jsonb_build_array((row_key->>'player_id')::bigint))
          or (row_key->>'game_id')::text!~'^20[0-9]{2}02[0-9]{4}$'
          or (row_key->>'slate_date')::date>=(i->>'slate_date')::date
          or (row_key->>'slate_date')::date between date '2026-01-03' and date '2026-04-16'
          or not exists(select 1 from jsonb_array_elements(i->'historical_sources') h
            where (row_key->>'slate_date')::date between (h->>'start')::date and (h->>'end')::date))
      or exists(select 1 from jsonb_array_elements(i->'aggregate_rows') row_key group by row_key->>'player_id' having count(*)>3)
      or (select count(*)<>count(distinct value) from jsonb_array_elements(i->'aggregate_rows')) then
      return jsonb_build_object('admitted',false,'error','FORGE_CANARY_AGGREGATE_KEYS_INVALID');
    end if;
  end if;
  select * into prior from forge_evidence_internal.forge_evidence_canary_scopes order by created_at desc,scope_id limit 1;
  if prior.scope_id is distinct from p_expected_scope_id or prior.state='active' then
    if prior.scope_id is not null then perform forge_evidence_internal.charge_forge_evidence_canary_v1(prior.scope_id,prior.intent_hash,'{}',true); end if;
    return jsonb_build_object('admitted',false,'error','FORGE_CANARY_SCOPE_CAS_CONFLICT');
  end if;
  c:=jsonb_build_object('read',0,'rpc',1,'write',1,'upload',0,'bytes',2*octet_length(p_intent_text)+65536,'catalog_row_writes',1,'control_row_writes',2);
  for k in select jsonb_object_keys(c) loop
    if (c->>k)::bigint>(i->'limits'->>k)::bigint then return jsonb_build_object('admitted',false,'error','FORGE_CANARY_BEGIN_BUDGET'); end if;
  end loop;
  if (i#>>'{limits,total}')::bigint<1 or extract(epoch from(clock_timestamp()-(i->>'activation_at')::timestamptz))*1000>(i#>>'{limits,wall_ms}')::bigint then
    return jsonb_build_object('admitted',false,'error','FORGE_CANARY_BEGIN_BUDGET');
  end if;
  insert into forge_evidence_internal.forge_evidence_canary_scopes(scope_id,intent_text,intent_hash,intent,state,counters)
    values(p_scope_id,p_intent_text,p_intent_hash,i,'active',c);
  perform set_config('fhfh.canary_scope_id',p_scope_id::text,true);
  perform forge_evidence_internal.append_forge_evidence_canary_attempt_v1(p_scope_id,'intent',jsonb_build_object('kind','intent','intent_hash',p_intent_hash,'intent',i));
  update forge_evidence_internal.forge_evidence_canary_scopes set actual_catalog_row_writes=1 where scope_id=p_scope_id;
  return forge_evidence_internal.forge_evidence_canary_state_v1(p_scope_id)||'{"admitted":true}'::jsonb;
end; $$;

create function public.inspect_forge_evidence_canary_v1(p_scope_id uuid,p_intent_hash text) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare r jsonb;
begin
  r:=forge_evidence_internal.charge_forge_evidence_canary_v1(p_scope_id,p_intent_hash,'{}',true,(select coalesce(sum(octet_length(o.payload::text)+1),0)::bigint
    from public.player_forecast_source_observations o where o.provider='forge-evidence' and o.dataset_key='forge-evidence-attempt-v1' and o.payload->>'scope_id'=p_scope_id::text));
  return r||jsonb_build_object('tickets',(select coalesce(jsonb_agg(o.payload),'[]') from public.player_forecast_source_observations o
    where o.provider='forge-evidence' and o.dataset_key='forge-evidence-attempt-v1' and o.payload->>'scope_id'=p_scope_id::text));
end; $$;

create function public.reserve_forge_evidence_canary_v1(p_scope_id uuid,p_intent_hash text,p_operation_key text,p_cost jsonb,p_target jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare s forge_evidence_internal.forge_evidence_canary_scopes; r jsonb; ticket jsonb; extra jsonb; k text;
begin
  select * into s from forge_evidence_internal.forge_evidence_canary_scopes where scope_id=p_scope_id for update;
  select jsonb_build_object('id',id,'payload',payload) into ticket from public.player_forecast_source_observations
    where provider='forge-evidence' and dataset_key='forge-evidence-attempt-v1' and entity_key=p_scope_id::text||':ticket:'||p_operation_key;
  if ticket is not null then
    r:=forge_evidence_internal.charge_forge_evidence_canary_v1(p_scope_id,p_intent_hash,'{}');
    if ticket#>'{payload,cost}' is distinct from p_cost or ticket#>'{payload,target}' is distinct from p_target then
      return r||'{"admitted":false,"error":"FORGE_CANARY_OPERATION_CONFLICT"}'::jsonb;
    end if;
    return r||jsonb_build_object('ticket',ticket);
  end if;
  if jsonb_typeof(p_cost) is distinct from 'object' then
    r:=forge_evidence_internal.charge_forge_evidence_canary_v1(p_scope_id,p_intent_hash,'{}');
    return r||'{"admitted":false,"error":"FORGE_CANARY_COST_INVALID"}'::jsonb;
  end if;
  for k in select jsonb_object_keys(p_cost) loop
    if k not in ('read','rpc','write','upload','bytes','catalog_row_writes','control_row_writes') or p_cost->>k!~'^[0-9]+$' then
      r:=forge_evidence_internal.charge_forge_evidence_canary_v1(p_scope_id,p_intent_hash,'{}');
      return r||'{"admitted":false,"error":"FORGE_CANARY_COST_INVALID"}'::jsonb;
    end if;
  end loop;
  extra:=coalesce(p_cost,'{}')||jsonb_build_object('catalog_row_writes',coalesce((p_cost->>'catalog_row_writes')::bigint,0)+1,
    'control_row_writes',coalesce((p_cost->>'control_row_writes')::bigint,0)+1);
  -- Invalid scope/target still consumes the actual admission request.
  if s.scope_id is null or p_operation_key is null or length(p_operation_key) not between 1 and 180
    or p_operation_key!~'^[a-zA-Z0-9._:-]+$' or jsonb_typeof(p_cost) is distinct from 'object'
    or p_target->>'game_id' is distinct from s.intent->>'game_id'
    or octet_length(p_target::text)>16384 or octet_length(p_cost::text)>4096
    or coalesce(p_target->>'kind','') not in ('register','visibility','census','upload','read','rpc')
    or p_target ? 'player_id' and not (forge_evidence_internal.model_players_forge_evidence_canary_v1(s.intent) @> jsonb_build_array(case when p_target->>'player_id'~'^[1-9][0-9]*$' then (p_target->>'player_id')::bigint else -1 end))
    or p_target->>'kind'='register' and (coalesce(p_target->>'payload_hash','')!~'^[a-f0-9]{64}$'
      or coalesce(length(p_target->>'entity_key'),0) not between 1 and 512
      or coalesce(p_target->>'dataset_key','') not in ('forge-evidence-packet-v1','forge-evidence-attempt-v1','forge-evidence-aggregate-v1','forge-evidence-source-v1'))
    or p_target ? 'source_key' and not (s.intent->'source_keys' ? (p_target->>'source_key'))
    or p_target->>'kind'='upload' and (coalesce(p_target->>'sha256','')!~'^[a-f0-9]{64}$'
      or p_target->>'object_key' not in ('forge-evidence/v1/blobs/'||(p_target->>'sha256'),'forge-evidence/v1/manifests/'||(p_target->>'sha256')||'.json')
      or (p_target->>'byte_count')::bigint not between 1 and 62914560
      or coalesce((p_cost->>'upload')::bigint,0)<1 or coalesce((p_cost->>'write')::bigint,0)<1
      or coalesce((p_cost->>'bytes')::bigint,0)<(p_target->>'byte_count')::bigint) then
    r:=forge_evidence_internal.charge_forge_evidence_canary_v1(p_scope_id,p_intent_hash,'{}');
    return r||'{"admitted":false,"error":"FORGE_CANARY_TARGET_INVALID"}'::jsonb;
  end if;
  r:=forge_evidence_internal.charge_forge_evidence_canary_v1(p_scope_id,p_intent_hash,extra);
  if not (r->>'admitted')::boolean then return r; end if;
  perform set_config('fhfh.canary_scope_id',p_scope_id::text,true);
  ticket:=forge_evidence_internal.append_forge_evidence_canary_attempt_v1(p_scope_id,'ticket:'||p_operation_key,
    jsonb_build_object('kind','ticket','intent_hash',p_intent_hash,'operation_key',p_operation_key,'cost',p_cost,'target',p_target));
  update forge_evidence_internal.forge_evidence_canary_scopes set actual_catalog_row_writes=actual_catalog_row_writes+1 where scope_id=p_scope_id;
  return forge_evidence_internal.forge_evidence_canary_state_v1(p_scope_id)||jsonb_build_object('admitted',true,'ticket',ticket);
end; $$;

create function forge_evidence_internal.forge_evidence_canary_ticket_v1(p_scope_id uuid,p_ticket_id uuid,p_kind text) returns jsonb
language sql security invoker set search_path='' as $$
  select payload from public.player_forecast_source_observations where id=p_ticket_id and provider='forge-evidence'
    and dataset_key='forge-evidence-attempt-v1' and payload->>'scope_id'=p_scope_id::text
    and payload->>'kind'='ticket' and payload#>>'{target,kind}'=p_kind
$$;

create function public.register_forge_evidence_canary_v1(p_scope_id uuid,p_intent_hash text,p_ticket_id uuid,
  p_dataset_key text,p_entity_key text,p_payload_text text,p_payload_hash text) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare r jsonb; t jsonb; p jsonb; s forge_evidence_internal.forge_evidence_canary_scopes; prior jsonb; observation jsonb;
  v jsonb; visible public.player_forecast_source_observations; error_message text; inserted_count bigint;
begin
  select * into s from forge_evidence_internal.forge_evidence_canary_scopes where scope_id=p_scope_id for update;
  t:=forge_evidence_internal.forge_evidence_canary_ticket_v1(p_scope_id,p_ticket_id,'register');
  select payload into prior from public.player_forecast_source_observations where provider='forge-evidence'
    and dataset_key='forge-evidence-attempt-v1' and entity_key=p_scope_id::text||':result:'||p_ticket_id::text;
  r:=forge_evidence_internal.charge_forge_evidence_canary_v1(p_scope_id,p_intent_hash,
    case when prior is null then '{"catalog_row_writes":2,"control_row_writes":1}'::jsonb else '{}'::jsonb end,false,2*octet_length(p_payload_text));
  if prior is not null then
    if prior->>'payload_hash' is distinct from p_payload_hash or prior->>'dataset_key' is distinct from p_dataset_key
      or prior->>'entity_key' is distinct from p_entity_key or prior->>'serialized_payload' is distinct from p_payload_text then
      return r||'{"admitted":false,"error":"FORGE_CANARY_REGISTRATION_CONFLICT"}'::jsonb;
    end if;
    return r||jsonb_build_object('observation',prior->'observation');
  end if;
  if not coalesce((r->>'admitted')::boolean,false) then return r; end if;
  if t is null or t->>'intent_hash' is distinct from p_intent_hash or t#>>'{target,dataset_key}' is distinct from p_dataset_key
    or t#>>'{target,entity_key}' is distinct from p_entity_key
    or coalesce(t#>>'{target,payload_hash}','')!~'^[a-f0-9]{64}$' or t#>>'{target,payload_hash}' is distinct from p_payload_hash or p_dataset_key not in
      ('forge-evidence-packet-v1','forge-evidence-attempt-v1','forge-evidence-aggregate-v1','forge-evidence-source-v1')
    or p_payload_hash is null or p_payload_hash!~'^[a-f0-9]{64}$'
    or p_payload_hash<>encode(sha256(convert_to(p_payload_text,'UTF8')),'hex') then
    return r||'{"admitted":false,"error":"FORGE_CANARY_REGISTRATION_TARGET_INVALID"}'::jsonb;
  end if;
  begin p:=p_payload_text::jsonb; exception when others then
    return r||'{"admitted":false,"error":"FORGE_CANARY_PAYLOAD_INVALID"}'::jsonb; end;
  if p ? 'game_id' and p->>'game_id' is distinct from s.intent->>'game_id'
    or p ? 'slate_date' and p->>'slate_date' is distinct from s.intent->>'slate_date'
    or p ? 'player_id' and not(forge_evidence_internal.model_players_forge_evidence_canary_v1(s.intent) @> jsonb_build_array((p->>'player_id')::bigint)) then
    return r||'{"admitted":false,"error":"FORGE_CANARY_REGISTRATION_SCOPE_INVALID"}'::jsonb;
  end if;
  if p_dataset_key='forge-evidence-aggregate-v1' then
    if p->>'player_id' is distinct from t#>>'{target,player_id}'
      or not(forge_evidence_internal.model_players_forge_evidence_canary_v1(s.intent) @> jsonb_build_array((p->>'player_id')::bigint))
      or jsonb_typeof(p->'rows') is distinct from 'array' or jsonb_array_length(p->'rows') not between 1 and 3
      or exists(select 1 from jsonb_array_elements(p->'rows') row_key where not exists(
        select 1 from jsonb_array_elements(s.intent->'aggregate_rows') declared
        where declared->>'player_id'=p->>'player_id' and declared->>'game_id'=row_key->>'game_id'
          and declared->>'slate_date'=row_key->>'slate_date')) then
      return r||'{"admitted":false,"error":"FORGE_CANARY_AGGREGATE_KEYS_INVALID"}'::jsonb;
    end if;
  end if;
  if p_dataset_key='forge-evidence-source-v1' then
    if p->>'scope_id' is distinct from p_scope_id::text or not(s.intent->'source_keys' ? (p->>'source_key'))
      or t#>>'{target,source_key}' is distinct from p->>'source_key'
      or not exists(select 1 from jsonb_array_elements(s.intent->'sources') declared
        where declared->>'source_key'=p->>'source_key' and coalesce(declared->>'source_url',declared->>'url')=p->>'source_url'
          and declared->>'provider'=p->>'provider' and declared->>'dataset_key'=p->>'dataset_key'
          and declared->>'entity_key'=p->>'entity_key' and coalesce(declared->'source_scope',declared->'scope')=p->'source_scope'
          and declared->'roster' is not distinct from p->'roster'
          and (declared->>'max_bytes')::bigint>=(p->>'byte_count')::bigint) then
      return r||'{"admitted":false,"error":"FORGE_CANARY_SOURCE_SCOPE_INVALID"}'::jsonb;
    end if;
  end if;
  if p_dataset_key='forge-evidence-packet-v1' then
    perform pg_advisory_xact_lock(hashtextextended('forge-game:'||(s.intent->>'game_id'),0));
    perform 1 from public.games where id=(s.intent->>'game_id')::bigint for share;
    if p->>'schedule_revision' is distinct from s.intent->>'schedule_revision'
      or (p->>'policy_cutoff_at')::timestamptz is distinct from (s.intent->>'policy_cutoff_at')::timestamptz
      or (p->>'scheduled_start_at')::timestamptz is distinct from (s.intent->>'scheduled_start_at')::timestamptz then
      return r||'{"admitted":false,"error":"FORGE_CANARY_PACKET_INTENT_MISMATCH"}'::jsonb;
    end if;
    if p->>'quality_grade'='A' or coalesce((p#>>'{certificate,evaluation_eligible}')::boolean,false) then
      if jsonb_typeof(p->'commit_visibility_observation_refs') is distinct from 'array' or jsonb_array_length(p->'commit_visibility_observation_refs')<1 then
        return r||'{"admitted":false,"error":"FORGE_CANARY_COMMIT_VISIBILITY_MISSING"}'::jsonb;
      end if;
      for v in select value from jsonb_array_elements(p->'commit_visibility_observation_refs') loop
        select * into visible from public.player_forecast_source_observations where id=(v->>'id')::uuid
          and provider='forge-evidence' and dataset_key='forge-evidence-visibility-v1'
          and v->>'provider'=provider and v->>'dataset_key'=dataset_key and v->>'entity_key'=entity_key
          and payload_hash=v->>'payload_hash' and available_at=(v->>'available_at')::timestamptz
          and payload->>'scope_id'=p_scope_id::text and payload->>'intent_hash'=p_intent_hash;
        if visible.id is null or visible.payload->>'game_id' is distinct from s.intent->>'game_id'
          or (visible.payload->>'observed_at')::timestamptz+interval '2 seconds'>=(s.intent->>'policy_cutoff_at')::timestamptz then
          return r||'{"admitted":false,"error":"FORGE_CANARY_COMMIT_VISIBILITY_INVALID"}'::jsonb;
        end if;
      end loop;
      if not exists(select 1 from jsonb_array_elements(p->'commit_visibility_observation_refs') v,
        public.player_forecast_source_observations vo,jsonb_array_elements(vo.payload->'references') ref
        where vo.id=(v->>'id')::uuid and ref->>'kind'='forecast'
        and ref->>'id'=p->>'forecast_revision_id' and ref->>'input_snapshot_id'=p->>'input_snapshot_id'
        and ref->>'input_snapshot_hash'=p->>'input_snapshot_hash' and ref->>'output_hash'=p->>'output_hash')
        or exists(select 1 from jsonb_array_elements(p->'source_observation_refs') source where not exists(
          select 1 from jsonb_array_elements(p->'commit_visibility_observation_refs') v,
            public.player_forecast_source_observations vo,jsonb_array_elements(vo.payload->'references') ref
          where vo.id=(v->>'id')::uuid and ref->>'kind'='source' and ref->>'id'=source->>'id' and ref->>'payload_hash'=source->>'payload_hash'
            and (vo.payload->>'observed_at')::timestamptz+interval '2 seconds'<=case when source->>'role'='population' then (p->>'policy_cutoff_at')::timestamptz else (p->>'information_cutoff_at')::timestamptz end)) then
        return r||'{"admitted":false,"error":"FORGE_CANARY_ORIGINAL_VISIBILITY_MISSING"}'::jsonb;
      end if;
    end if;
    if p->>'quality_grade' in ('A','B') and coalesce((p#>>'{certificate,evaluation_eligible}')::boolean,false) then
      if s.census_id is null or s.census_id::text is distinct from p#>>'{census_observation_ref,id}' then
        return r||'{"admitted":false,"error":"FORGE_CANARY_FROZEN_CENSUS_MISSING"}'::jsonb;
      end if;
      if (select payload from public.player_forecast_source_observations where id=s.census_id) is distinct from
        forge_evidence_internal.derive_forge_t60_census_v1((s.intent->>'game_id')::bigint,(s.intent->>'slate_date')::date,
          s.intent->>'schedule_revision',(s.intent->>'policy_cutoff_at')::timestamptz,(s.intent->>'scheduled_start_at')::timestamptz) then
        return r||'{"admitted":false,"error":"FORGE_CANARY_CENSUS_CHANGED"}'::jsonb;
      end if;
    end if;
  end if;
  perform set_config('fhfh.canary_scope_id',p_scope_id::text,true);
  perform set_config('fhfh.canary_ticket_id',p_ticket_id::text,true);
  begin
    inserted_count:=case when exists(select 1 from public.player_forecast_source_observations where provider='forge-evidence' and dataset_key=p_dataset_key and entity_key=p_entity_key) then 1 else 2 end;
    observation:=public.register_forge_evidence_v1(p_dataset_key,p_entity_key,p_payload_text,p_payload_hash);
    perform forge_evidence_internal.append_forge_evidence_canary_attempt_v1(p_scope_id,'result:'||p_ticket_id::text,
      jsonb_build_object('kind','result','ticket_id',p_ticket_id,'dataset_key',p_dataset_key,'entity_key',p_entity_key,
        'payload_hash',p_payload_hash,'serialized_payload',p_payload_text,'observation',observation));
  exception when others then
    get stacked diagnostics error_message=message_text;
    return r||jsonb_build_object('admitted',false,'error',error_message);
  end;
  update forge_evidence_internal.forge_evidence_canary_scopes set actual_catalog_row_writes=actual_catalog_row_writes+inserted_count where scope_id=p_scope_id;
  return forge_evidence_internal.forge_evidence_canary_state_v1(p_scope_id)||jsonb_build_object('admitted',true,'observation',observation);
end; $$;

create function public.observe_forge_evidence_visibility_canary_v1(p_scope_id uuid,p_intent_hash text,p_ticket_id uuid,p_references jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare r jsonb; t jsonb; s forge_evidence_internal.forge_evidence_canary_scopes; requested jsonb; refs jsonb:='[]'; actual jsonb;
  o public.player_forecast_source_observations; f public.forge_game_revisions; snapshot public.player_forecast_source_observations;
  contents text; observation jsonb; prior public.player_forecast_source_observations; observed timestamptz;
begin
  select * into s from forge_evidence_internal.forge_evidence_canary_scopes where scope_id=p_scope_id for update;
  t:=forge_evidence_internal.forge_evidence_canary_ticket_v1(p_scope_id,p_ticket_id,'visibility');
  select * into prior from public.player_forecast_source_observations where provider='forge-evidence'
    and dataset_key='forge-evidence-visibility-v1' and entity_key=p_scope_id::text||':'||p_ticket_id::text;
  r:=forge_evidence_internal.charge_forge_evidence_canary_v1(p_scope_id,p_intent_hash,
    case when prior.id is null then '{"catalog_row_writes":1,"control_row_writes":1}'::jsonb else '{}'::jsonb end,false,3*octet_length(p_references::text));
  if not coalesce((r->>'admitted')::boolean,false) then return r; end if;
  if t is null or t->>'intent_hash' is distinct from p_intent_hash or jsonb_typeof(p_references) is distinct from 'array'
    or jsonb_array_length(p_references) not between 1 and 1000 then
    return r||'{"admitted":false,"error":"FORGE_CANARY_VISIBILITY_TARGET_INVALID"}'::jsonb;
  end if;
  if prior.id is not null then
    if prior.metadata->'requested_references' is distinct from p_references then return r||'{"admitted":false,"error":"FORGE_CANARY_VISIBILITY_CONFLICT"}'::jsonb; end if;
    return r||jsonb_build_object('observation',jsonb_build_object('id',prior.id,'provider',prior.provider,'dataset_key',prior.dataset_key,
      'entity_key',prior.entity_key,'payload_hash',prior.payload_hash,'available_at',prior.available_at),
      'payload',prior.payload,'serialized_payload',prior.metadata->>'serialized_payload');
  end if;
  observed:=clock_timestamp();
  if observed>=(s.intent->>'policy_cutoff_at')::timestamptz then return r||'{"admitted":false,"error":"FORGE_CANARY_VISIBILITY_TOO_LATE"}'::jsonb; end if;
  for requested in select value from jsonb_array_elements(p_references) loop
    if requested->>'kind'='source' then
      select * into o from public.player_forecast_source_observations where id=(requested->>'id')::uuid;
      if o.id is null or o.provider is distinct from requested->>'provider' or o.dataset_key is distinct from requested->>'dataset_key'
        or o.entity_key is distinct from requested->>'entity_key' or o.payload_hash is distinct from requested->>'payload_hash'
        or o.available_at is distinct from (requested->>'available_at')::timestamptz
        or not(s.intent->'source_keys' ? (o.provider||':'||o.dataset_key||':'||o.entity_key)
          or o.provider='forge-evidence' and o.dataset_key='forge-evidence-source-v1' and o.payload->>'scope_id'=p_scope_id::text
            and s.intent->'source_keys' ? (o.payload->>'source_key'))
        or s.intent ? 'original_source_refs' and not(o.provider='forge-evidence' and o.dataset_key='forge-evidence-source-v1' and o.payload->>'scope_id'=p_scope_id::text)
          and not(s.intent->'original_source_refs' @> jsonb_build_array(requested-'kind'))
        or not exists(select 1 from public.player_forecast_source_observations q where q.id=o.id
          and pg_xact_status(q.xmin::text::xid8)='committed') then
        return r||'{"admitted":false,"error":"FORGE_CANARY_SOURCE_NOT_COMMITTED"}'::jsonb;
      end if;
      actual:=jsonb_build_object('kind','source','id',o.id,'provider',o.provider,'dataset_key',o.dataset_key,
        'entity_key',o.entity_key,'payload_hash',o.payload_hash,'available_at',o.available_at);
    elsif requested->>'kind'='forecast' then
      select * into f from public.forge_game_revisions where id=(requested->>'id')::uuid;
      select * into snapshot from public.player_forecast_source_observations where id=f.input_snapshot_id;
      if f.id is null or f.game_id<>(s.intent->>'game_id')::bigint or f.slate_date<>(s.intent->>'slate_date')::date
        or f.run_id::text is distinct from requested->>'run_id' or f.input_snapshot_id::text is distinct from requested->>'input_snapshot_id'
        or snapshot.payload_hash is distinct from requested->>'input_snapshot_hash'
        or f.published_at is distinct from (requested->>'published_at')::timestamptz
        or f.published_at>=observed or snapshot.provider<>'forge' or snapshot.dataset_key<>'forge-run-inputs-v1'
        or snapshot.entity_key<>f.run_id::text or snapshot.payload->>'runId'<>f.run_id::text
        or snapshot.payload->>'slateDate'<>f.slate_date::text or snapshot.payload->>'horizonGames'<>'1'
        or snapshot.payload->>'replayClassification'<>'captured_live'
        or snapshot.payload->>'outputHash' is distinct from requested->>'output_hash'
        or not(snapshot.payload->'gameIds' @> jsonb_build_array(f.game_id) or snapshot.payload->'gameIds'='[]'::jsonb)
        or jsonb_typeof(f.payload->'players') is distinct from 'array' or jsonb_array_length(f.payload->'players')=0
        or exists(select 1 from jsonb_array_elements(f.payload->'players') p where p->>'game_id'<>f.game_id::text
          or p->>'run_id'<>f.run_id::text or p->>'horizon_games'<>'1'
          or not(forge_evidence_internal.model_players_forge_evidence_canary_v1(s.intent) @> jsonb_build_array((p->>'player_id')::bigint)))
        or not exists(select 1 from public.forge_game_revisions q where q.id=f.id and pg_xact_status(q.xmin::text::xid8)='committed')
        or not exists(select 1 from public.player_forecast_source_observations q where q.id=snapshot.id and pg_xact_status(q.xmin::text::xid8)='committed') then
        return r||'{"admitted":false,"error":"FORGE_CANARY_FORECAST_NOT_COMMITTED"}'::jsonb;
      end if;
      actual:=jsonb_build_object('kind','forecast','id',f.id,'run_id',f.run_id,'input_snapshot_id',f.input_snapshot_id,
        'input_snapshot_hash',snapshot.payload_hash,'published_at',f.published_at,'game_id',f.game_id,'slate_date',f.slate_date,
        'output_hash',snapshot.payload->>'outputHash');
    else return r||'{"admitted":false,"error":"FORGE_CANARY_REFERENCE_KIND_INVALID"}'::jsonb;
    end if;
    refs:=refs||jsonb_build_array(actual);
  end loop;
  contents:=jsonb_build_object('version','forge-evidence-visibility-v1','scope_id',p_scope_id,'intent_hash',p_intent_hash,
    'game_id',(s.intent->>'game_id')::bigint,'slate_date',s.intent->>'slate_date','observed_at',observed,'references',refs,'serving_eligible',false)::text;
  perform set_config('fhfh.canary_scope_id',p_scope_id::text,true);
  perform set_config('fhfh.canary_ticket_id',p_ticket_id::text,true);
  insert into public.player_forecast_source_observations(provider,dataset_key,entity_kind,entity_key,observed_at,available_at,payload_hash,payload,metadata)
    values('forge-evidence','forge-evidence-visibility-v1','private_evidence',p_scope_id::text||':'||p_ticket_id::text,observed,observed,
      encode(sha256(convert_to(contents,'UTF8')),'hex'),contents::jsonb,
      jsonb_build_object('serialized_payload',contents,'requested_references',p_references)) returning
      jsonb_build_object('id',id,'provider',provider,'dataset_key',dataset_key,'entity_key',entity_key,'payload_hash',payload_hash,'available_at',available_at) into observation;
  update forge_evidence_internal.forge_evidence_canary_scopes set actual_catalog_row_writes=actual_catalog_row_writes+1 where scope_id=p_scope_id;
  return forge_evidence_internal.forge_evidence_canary_state_v1(p_scope_id)||jsonb_build_object('admitted',true,'observation',observation,'payload',contents::jsonb,'serialized_payload',contents);
end; $$;

create function public.capture_forge_t60_census_canary_v1(p_scope_id uuid,p_intent_hash text,p_ticket_id uuid) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare s forge_evidence_internal.forge_evidence_canary_scopes; r jsonb; t jsonb; result jsonb; census jsonb; observed timestamptz;
begin
  select * into s from forge_evidence_internal.forge_evidence_canary_scopes where scope_id=p_scope_id for update;
  t:=forge_evidence_internal.forge_evidence_canary_ticket_v1(p_scope_id,p_ticket_id,'census');
  r:=forge_evidence_internal.charge_forge_evidence_canary_v1(p_scope_id,p_intent_hash,
    case when s.census_id is null then '{"catalog_row_writes":1,"control_row_writes":1}'::jsonb else '{}'::jsonb end);
  if not coalesce((r->>'admitted')::boolean,false) then return r; end if;
  if t is null or t->>'intent_hash' is distinct from p_intent_hash then return r||'{"admitted":false,"error":"FORGE_CANARY_CENSUS_TARGET_INVALID"}'::jsonb; end if;
  observed:=clock_timestamp();
  if observed<(s.intent->>'policy_cutoff_at')::timestamptz or observed>=(s.intent->>'scheduled_start_at')::timestamptz then
    return r||'{"admitted":false,"error":"FORGE_CANARY_CENSUS_CAPTURE_WINDOW"}'::jsonb;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('forge-game:'||(s.intent->>'game_id'),0));
  perform 1 from public.games where id=(s.intent->>'game_id')::bigint for share;
  census:=forge_evidence_internal.derive_forge_t60_census_v1((s.intent->>'game_id')::bigint,(s.intent->>'slate_date')::date,
    s.intent->>'schedule_revision',(s.intent->>'policy_cutoff_at')::timestamptz,(s.intent->>'scheduled_start_at')::timestamptz);
  if s.census_id is not null then
    if (select payload from public.player_forecast_source_observations where id=s.census_id) is distinct from census then
      return r||'{"admitted":false,"error":"FORGE_CANARY_CENSUS_CHANGED"}'::jsonb;
    end if;
  else
    if exists(select 1 from jsonb_array_elements(census->'revisions') rev where not exists(
      select 1 from public.player_forecast_source_observations v,jsonb_array_elements(v.payload->'references') ref
      where v.provider='forge-evidence' and v.dataset_key='forge-evidence-visibility-v1' and v.payload->>'scope_id'=p_scope_id::text
        and (v.payload->>'observed_at')::timestamptz<(s.intent->>'policy_cutoff_at')::timestamptz
        and ref->>'kind'='forecast' and ref->>'id'=rev->>'revision_id' and ref->>'input_snapshot_hash'=rev->>'input_snapshot_hash')) then
      return r||'{"admitted":false,"error":"FORGE_CANARY_CENSUS_VISIBILITY_INCOMPLETE"}'::jsonb;
    end if;
    result:=public.capture_forge_t60_census_v1((s.intent->>'game_id')::bigint,(s.intent->>'slate_date')::date,
      s.intent->>'schedule_revision',(s.intent->>'policy_cutoff_at')::timestamptz,(s.intent->>'scheduled_start_at')::timestamptz);
    update forge_evidence_internal.forge_evidence_canary_scopes set census_id=(result#>>'{observation,id}')::uuid,
      actual_catalog_row_writes=actual_catalog_row_writes+1 where scope_id=p_scope_id;
  end if;
  if result is null then select jsonb_build_object('observation',jsonb_build_object('id',id,'provider',provider,'dataset_key',dataset_key,
    'entity_key',entity_key,'payload_hash',payload_hash,'available_at',available_at),'payload',payload,'serialized_payload',metadata->>'serialized_payload')
    into result from public.player_forecast_source_observations where id=s.census_id; end if;
  return forge_evidence_internal.forge_evidence_canary_state_v1(p_scope_id)||result||'{"admitted":true}'::jsonb;
end; $$;

create function public.close_forge_evidence_canary_v1(p_scope_id uuid,p_intent_hash text,p_expected_revision bigint,p_reason text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare s forge_evidence_internal.forge_evidence_canary_scopes; r jsonb;
begin
  select * into s from forge_evidence_internal.forge_evidence_canary_scopes where scope_id=p_scope_id for update;
  r:=forge_evidence_internal.charge_forge_evidence_canary_v1(p_scope_id,p_intent_hash,'{}',true);
  if s.intent_hash is distinct from p_intent_hash or s.revision is distinct from p_expected_revision
    or coalesce(length(p_reason),0) not between 1 and 512 then
    return r||'{"admitted":false,"error":"FORGE_CANARY_CLOSE_CAS_CONFLICT"}'::jsonb;
  end if;
  -- Closing/recovery remains possible after expiry/exhaustion. Its real overhead
  -- is retained above; it cannot admit uploads or refund uncertain tickets.
  update forge_evidence_internal.forge_evidence_canary_scopes set state='closed',closed_at=coalesce(closed_at,clock_timestamp()),close_reason=coalesce(close_reason,p_reason),
    counters=jsonb_set(counters,'{control_row_writes}',to_jsonb((counters->>'control_row_writes')::bigint+1)) where scope_id=p_scope_id;
  return forge_evidence_internal.forge_evidence_canary_state_v1(p_scope_id)||'{"admitted":true}'::jsonb;
end; $$;

-- Compatibility registration cannot manufacture scoped authority. The settings
-- bind function parameters; the server's call stack additionally proves that a
-- real scoped routine admitted this insertion (caller-set GUCs alone do not).
create function forge_evidence_internal.guard_scoped_forge_evidence_v1() returns trigger
language plpgsql security invoker set search_path='' as $$
declare stack text; s forge_evidence_internal.forge_evidence_canary_scopes; t jsonb; scope_text text;
begin
  if new.provider<>'forge-evidence' or not(new.dataset_key in ('forge-evidence-source-v1','forge-evidence-visibility-v1')
    or new.dataset_key='forge-evidence-attempt-v1' and (new.payload ? 'scope_id' or coalesce(new.payload->>'kind'='ticket',false))
    or new.dataset_key='forge-evidence-packet-v1' and (coalesce(new.payload->>'quality_grade'='A',false)
      or coalesce((new.payload#>>'{certificate,evaluation_eligible}')::boolean,false))) then return new; end if;
  get diagnostics stack=pg_context;
  scope_text:=current_setting('fhfh.canary_scope_id',true);
  if scope_text is null or new.dataset_key<>'forge-evidence-packet-v1' and scope_text is distinct from new.payload->>'scope_id' then
    raise exception 'FORGE_CANARY_SCOPED_MINT_REQUIRED';
  end if;
  select * into s from forge_evidence_internal.forge_evidence_canary_scopes where scope_id=scope_text::uuid;
  if s.scope_id is null or s.state<>'active' or clock_timestamp()>=(s.intent->>'expires_at')::timestamptz then
    raise exception 'FORGE_CANARY_SCOPED_MINT_REQUIRED';
  end if;
  if new.dataset_key='forge-evidence-visibility-v1' then
    if position('function public.observe_forge_evidence_visibility_canary_v1(uuid,text,uuid,jsonb)' in stack)=0 then
      raise exception 'FORGE_CANARY_SCOPED_MINT_REQUIRED';
    end if;
    t:=forge_evidence_internal.forge_evidence_canary_ticket_v1(s.scope_id,current_setting('fhfh.canary_ticket_id',true)::uuid,'visibility');
    if t is null or t->>'intent_hash'<>s.intent_hash or new.payload->>'intent_hash'<>s.intent_hash then
      raise exception 'FORGE_CANARY_SCOPED_MINT_REQUIRED';
    end if;
  elsif new.dataset_key='forge-evidence-source-v1' then
    if position('function public.register_forge_evidence_canary_v1(uuid,text,uuid,text,text,text,text)' in stack)=0 then
      raise exception 'FORGE_CANARY_SCOPED_MINT_REQUIRED';
    end if;
    t:=forge_evidence_internal.forge_evidence_canary_ticket_v1(s.scope_id,current_setting('fhfh.canary_ticket_id',true)::uuid,'register');
    if t is null or t->>'intent_hash'<>s.intent_hash or t#>>'{target,dataset_key}'<>new.dataset_key
      or t#>>'{target,entity_key}'<>new.entity_key then raise exception 'FORGE_CANARY_SCOPED_MINT_REQUIRED'; end if;
  elsif new.dataset_key='forge-evidence-packet-v1' then
    if position('function public.register_forge_evidence_canary_v1(uuid,text,uuid,text,text,text,text)' in stack)=0 then
      raise exception 'FORGE_CANARY_SCOPED_MINT_REQUIRED';
    end if;
    t:=forge_evidence_internal.forge_evidence_canary_ticket_v1(s.scope_id,current_setting('fhfh.canary_ticket_id',true)::uuid,'register');
    if t is null or t->>'intent_hash'<>s.intent_hash or t#>>'{target,dataset_key}'<>new.dataset_key
      or t#>>'{target,entity_key}'<>new.entity_key or new.payload->>'game_id'<>s.intent->>'game_id' then
      raise exception 'FORGE_CANARY_SCOPED_MINT_REQUIRED';
    end if;
  elsif new.payload->>'kind'='ticket' then
    if position('function public.reserve_forge_evidence_canary_v1(uuid,text,text,jsonb,jsonb)' in stack)=0
      or new.payload->>'intent_hash'<>s.intent_hash then raise exception 'FORGE_CANARY_SCOPED_MINT_REQUIRED'; end if;
  elsif new.payload->>'kind'='intent' then
    if position('function public.begin_forge_evidence_canary_v1(uuid,text,text,uuid)' in stack)=0 then
      raise exception 'FORGE_CANARY_SCOPED_MINT_REQUIRED';
    end if;
  elsif position('function public.register_forge_evidence_canary_v1(uuid,text,uuid,text,text,text,text)' in stack)=0 then
    raise exception 'FORGE_CANARY_SCOPED_MINT_REQUIRED';
  end if;
  return new;
end; $$;
revoke all on function forge_evidence_internal.guard_scoped_forge_evidence_v1() from public,anon,authenticated,service_role;
create trigger forge_evidence_scoped_mint_guard before insert on public.player_forecast_source_observations
  for each row execute function forge_evidence_internal.guard_scoped_forge_evidence_v1();

-- Every new callable function uses invoker rights and an empty search path.
do $$ declare f record; begin
  for f in select p.oid::regprocedure signature,p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname in ('public','forge_evidence_internal') and (p.proname like '%forge_evidence_canary%v1'
      or p.proname in ('observe_forge_evidence_visibility_canary_v1','capture_forge_t60_census_canary_v1')) loop
    execute format('revoke all on function %s from public,anon,authenticated,service_role',f.signature);
    if f.proname<>'guard_forge_evidence_canary_scope_v1' then execute format('grant execute on function %s to service_role',f.signature); end if;
  end loop;
end $$;
commit;
