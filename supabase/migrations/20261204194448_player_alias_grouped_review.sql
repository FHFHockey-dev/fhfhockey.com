begin;

create table public.player_alias_review_previews (
  id uuid primary key default gen_random_uuid(), actor jsonb not null, request jsonb not null,
  manifest jsonb not null, created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null default (clock_timestamp() + interval '20 minutes')
);
create table public.player_alias_review_decisions (
  id uuid primary key default gen_random_uuid(), preview_id uuid not null unique references public.player_alias_review_previews,
  actor jsonb not null, scope text not null check (scope in ('pending','history')),
  mode text not null check (mode in ('apply','mention','save','save_apply','ignore','defer','undo','replace')),
  player_id bigint, idempotency_key uuid not null, alias_id uuid,
  supersedes uuid references public.player_alias_review_decisions, reason text,
  created_at timestamptz not null default clock_timestamp(), unique(actor,idempotency_key)
);
create table public.player_alias_review_targets (
  id uuid primary key default gen_random_uuid(), decision_id uuid not null references public.player_alias_review_decisions,
  target_key text not null, queue_id uuid, frozen jsonb not null,
  state text not null default 'queued' check(state in ('queued','running','awaiting','deferred','conflict','exhausted','verified','ignored','superseded','reopened','skipped')),
  reason text, generation integer not null default 1, attempts integer not null default 0,
  due_at timestamptz not null default now(), serviced_at timestamptz,
  prior_row jsonb, written_row jsonb, correction_id uuid,
  unique(decision_id,target_key)
);
create index player_alias_review_targets_due on public.player_alias_review_targets(decision_id,due_at,serviced_at,id);
create index player_alias_review_targets_open on public.player_alias_review_targets(queue_id)
 where queue_id is not null and state in ('queued','running','awaiting','deferred','conflict','exhausted');
create table public.player_alias_review_corrections (
  id uuid primary key, target_id uuid not null unique references public.player_alias_review_targets,
  player_id bigint, original jsonb not null, effects jsonb not null, created_at timestamptz not null default clock_timestamp()
);
create table public.player_alias_review_events (
  effect_key text primary key, decision_id uuid not null references public.player_alias_review_decisions,
  target_id uuid references public.player_alias_review_targets, queue_id uuid, kind text not null,
  data jsonb not null default '{}', at timestamptz not null default clock_timestamp()
);
create index player_alias_review_events_window on public.player_alias_review_events(at,kind,queue_id);
create index player_alias_review_events_decision on public.player_alias_review_events(decision_id,kind,at);
create table public.player_alias_rule_versions (
  id uuid primary key default gen_random_uuid(), alias_id uuid not null, decision_id uuid not null references public.player_alias_review_decisions,
  normalized_alias text not null, player_id bigint not null, rule jsonb not null, effective_at timestamptz not null, ended_at timestamptz, ended_by uuid references public.player_alias_review_decisions deferrable initially deferred
);
create unique index player_alias_rule_versions_active on public.player_alias_rule_versions(normalized_alias,player_id) where ended_at is null;
create table public.player_alias_review_queue_history (
  seq bigint generated always as identity primary key, queue_id uuid not null, spelling text not null,
  original_id text, published_at timestamptz, open boolean not null, disposition text not null,
  kind text not null, at timestamptz not null default clock_timestamp(), row_data jsonb not null, source_basis text
);
create index player_alias_review_history_uuid on public.player_alias_review_queue_history(queue_id,seq desc);
create index player_alias_review_history_group on public.player_alias_review_queue_history(spelling,queue_id,seq desc);
create index player_alias_review_history_clock on public.player_alias_review_queue_history(at,seq);
create table public.player_alias_review_baseline (id boolean primary key default true check(id), started_at timestamptz not null);
insert into public.player_alias_review_baseline values(true,clock_timestamp());

do $$ declare t text; begin
  foreach t in array array['player_alias_review_previews','player_alias_review_decisions','player_alias_review_targets',
    'player_alias_review_corrections','player_alias_review_events','player_alias_rule_versions','player_alias_review_queue_history','player_alias_review_baseline'] loop
    execute format('alter table public.%I enable row level security',t);
    execute format('revoke all on public.%I from public,anon,authenticated,service_role',t);
    execute format('grant select,insert on public.%I to service_role',t);
  end loop;
end $$;
grant update(state,reason,generation,attempts,due_at,serviced_at,prior_row,written_row,correction_id) on public.player_alias_review_targets to service_role;
grant update(ended_at,ended_by) on public.player_alias_rule_versions to service_role;
grant usage,select on sequence public.player_alias_review_queue_history_seq_seq to service_role;

-- The ordered history gives read-only snapshots a commit-consistent high-water mark.
-- Serialize only the review history append. A concurrent late arrival sorts into the next snapshot.
create function public.alias_review_record_queue(p_row jsonb,p_kind text,p_disposition text default null)
returns void language plpgsql volatile security invoker set search_path='' as $$
declare
  q uuid:=(p_row->>'id')::uuid; prior public.player_alias_review_queue_history; active boolean; stamp timestamptz;
  disposition text; original_id text; published text; kind text:=p_kind; capture jsonb; receipt_capture_key text:=p_row#>>'{metadata,captureKey}';
  source_basis text; quote boolean; native jsonb; fx jsonb; body text; byline text; public_url text; proof_clock text; proof_at timestamptz;
begin
  perform pg_advisory_xact_lock(hashtextextended('alias-review:queue-history',0));
  select * into prior from public.player_alias_review_queue_history h where h.queue_id=q order by seq desc limit 1;
  select exists(select 1 from public.player_alias_review_targets where queue_id=q
    and state in ('queued','running','awaiting','deferred','conflict','exhausted')) into active;
  active:=p_kind <> 'deleted' and (p_row->>'status'='pending' or active);
  disposition:=coalesce(p_disposition,case when active then 'open' else 'legacy_'||(p_row->>'status') end);
  if p_kind='update' and prior.open=false and active then kind:='reopened'; end if;
  published:=p_row#>>'{metadata,sourcePublishedAt}';
  original_id:=coalesce(p_row#>>'{metadata,primaryTweetId}',p_row#>>'{metadata,originalTweetId}',p_row#>>'{metadata,sourceProvenance,originalTweetId}',p_row->>'tweet_id');
  if receipt_capture_key is not null then
    if p_row->>'source'='lines_ccc' then
      select to_jsonb(s) into capture from public.lines_ccc s where s.capture_key=receipt_capture_key and s.source=p_row->>'source';
    else
      select to_jsonb(s) into capture from public.line_source_snapshots s where s.capture_key=receipt_capture_key and s.source=p_row->>'source';
    end if;
    if capture->>'primary_text_source'='quoted_oembed' then
      original_id:=capture->>'quoted_tweet_id'; published:=coalesce(capture#>>'{metadata,quotedPostedAt}',published);
    elsif capture->>'primary_text_source'='retweet_oembed' then
      original_id:=coalesce(capture#>>'{metadata,sourceProvenance,originalTweetId}',p_row#>>'{metadata,primaryTweetId}');
      published:=coalesce(capture#>>'{metadata,sourceProvenance,originalPublishedAt}',published);
    elsif capture is not null then
      original_id:=coalesce(capture->>'tweet_id',original_id); published:=coalesce(capture->>'tweet_posted_at',published);
    end if;
  end if;
  begin stamp:=published::timestamptz; exception when invalid_datetime_format or datetime_field_overflow then stamp:=null; end;
  if capture is not null then
    quote:=capture->>'primary_text_source'='quoted_oembed';
    if capture#>>'{raw_payload,data,id}'=original_id then native:=capture#>'{raw_payload,data}';
    else
      select t into native from jsonb_array_elements(case when jsonb_typeof(capture#>'{raw_payload,includes,tweets}')='array'
        then capture#>'{raw_payload,includes,tweets}' else '[]'::jsonb end) t where t->>'id'=original_id limit 1;
    end if;
    fx:=case when quote then capture#>'{raw_payload,fx,quote}' else capture#>'{raw_payload,fx}' end;
    body:=coalesce(native->>'text',case when fx->>'id'=original_id then fx#>>'{raw_text,text}' end,
      case when quote then capture->>'quoted_raw_text' else capture->>'raw_text' end);
    byline:=case when quote then capture->>'quoted_author_handle'
      else coalesce(capture#>>'{metadata,sourceProvenance,originalAuthor}',capture->>'source_handle') end;
    public_url:=case when quote then capture->>'quoted_tweet_url'
      else coalesce(capture->>'tweet_url',capture->>'source_url',capture#>>'{metadata,providerPostUrl}') end;
    proof_clock:=case when quote then coalesce(capture#>>'{metadata,quotedPostedAt}',capture->>'tweet_posted_at')
      when capture->>'tweet_id'<>original_id then coalesce(native->>'created_at',capture#>>'{metadata,sourceProvenance,originalPublishedAt}')
      else capture->>'tweet_posted_at' end;
    begin proof_at:=proof_clock::timestamptz; exception when invalid_datetime_format or datetime_field_overflow then proof_at:=null; end;
    source_basis:=encode(sha256(convert_to(jsonb_build_array(coalesce(quote,false),original_id,nullif(capture->>'tweet_id',original_id),
      extract(epoch from proof_at),extract(epoch from (capture->>'observed_at')::timestamptz),body,
      lower(ltrim(byline,'@')),native->>'author_id',regexp_match(lower(public_url),'^https://(?:www\.)?(?:x|twitter)\.com/([a-z0-9_]{1,15}|i/web)/status(?:es)?/([0-9]+)/?(?:[?#].*)?$'),
      capture->>'detected_league',coalesce(capture->>'nhl_filter_status'='rejected_non_nhl',false),
      case when not quote and capture->>'tweet_id'<>original_id then capture->>'raw_text' end)::text,'UTF8')),'hex');
  end if;
  if p_kind='source' and p_disposition is null then
    if not prior.open and prior.disposition in ('verified','ignored') then
      if prior.source_basis is not distinct from source_basis then
        disposition:=prior.disposition;
      else
        active:=true;disposition:='source_reopened';kind:='reopened';
      end if;
    elsif prior.open then
      -- A source refresh has no authority to close an outstanding or previously reopened receipt.
      active:=true;disposition:=prior.disposition;
    end if;
  elsif p_kind='update' and p_disposition is null and prior.open and prior.disposition='source_reopened'
    and p_row->>'status' is not distinct from prior.row_data->>'status'
    and p_row->>'resolved_player_id' is not distinct from prior.row_data->>'resolved_player_id'
    and p_row->>'resolved_alias_id' is not distinct from prior.row_data->>'resolved_alias_id' then
    active:=true;disposition:=prior.disposition;
  end if;
  insert into public.player_alias_review_queue_history(queue_id,spelling,original_id,published_at,open,disposition,kind,row_data,source_basis)
  values(q,coalesce(nullif(btrim(p_row->>'normalized_name'),''),lower(btrim(p_row->>'raw_name')),''),original_id,stamp,active,disposition,kind,p_row,source_basis);
end $$;

create function public.alias_review_queue_trigger() returns trigger language plpgsql security definer set search_path='' as $$
begin
  if tg_op='DELETE' then perform public.alias_review_record_queue(to_jsonb(old),'deleted'); return old; end if;
  perform public.alias_review_record_queue(to_jsonb(new),case when tg_op='INSERT' then 'arrival' else 'update' end);
  return new;
end $$;
create trigger player_alias_review_queue_journal after insert or update or delete on public.lineup_unresolved_player_names
 for each row execute function public.alias_review_queue_trigger();
-- The trigger DDL fences concurrent intake until the baseline transaction commits.
select public.alias_review_record_queue(to_jsonb(q),'baseline') from public.lineup_unresolved_player_names q;

create function public.alias_review_open_at(p_snapshot bigint, p_name text default null)
returns setof public.player_alias_review_queue_history stable language sql security invoker set search_path='' as $$
  select h.* from (select distinct on (queue_id) v.* from public.player_alias_review_queue_history v
    where v.seq<=p_snapshot and (p_name is null or v.spelling=p_name)
    order by v.queue_id,v.seq desc) h
  where h.open and (p_name is null or not exists(select 1 from public.player_alias_review_queue_history newer
    where newer.queue_id=h.queue_id and newer.seq>h.seq and newer.seq<=p_snapshot))
$$;

create function public.alias_review_queue_page(p_view text,p_name text default null,p_snapshot bigint default null,
 p_offset integer default 0,p_limit integer default 50,p_queue_id uuid default null,p_original text default null)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare s bigint; items jsonb; total bigint;
begin
  if p_offset<0 or p_limit not between 1 and 200 or p_view not in ('groups','mentions','mention','history') then raise invalid_parameter_value; end if;
  select coalesce(max(seq),0) into s from public.player_alias_review_queue_history;
  if p_snapshot<0 or p_snapshot>s then raise invalid_parameter_value; end if;
  s:=coalesce(p_snapshot,s);
  if p_view='groups' then
    with groups as (select spelling,count(*) mentions,count(distinct original_id) posts,max(published_at) newest
      from public.alias_review_open_at(s) group by spelling),
    page as (select * from groups order by newest desc nulls last,spelling collate "C" limit p_limit offset p_offset)
    select (select count(*) from groups),coalesce(jsonb_agg(to_jsonb(page) order by newest desc nulls last,spelling collate "C"),'[]') into total,items from page;
  else
    with candidates as (
      select * from public.alias_review_open_at(s,p_name) where p_view='mentions' and (p_original is null or original_id=p_original)
      union all
      select latest.* from (select distinct on(queue_id) v.* from public.player_alias_review_queue_history v
        where v.seq<=s and (p_view='mention' and queue_id=p_queue_id or p_view='history' and spelling=p_name)
        order by queue_id,seq desc) latest where p_view='mention' or p_view='history' and not latest.open
    ), page as (select * from candidates order by published_at desc nulls last,original_id collate "C" nulls last,queue_id
      limit p_limit offset p_offset)
    select (select count(*) from candidates),coalesce(jsonb_agg(row_data||jsonb_build_object('open',open,'disposition',disposition,
      'publishedAt',published_at,'originalId',original_id,'snapshotRevision',seq::text,
      'outstanding',(select jsonb_build_object('id',t.id,'decisionId',t.decision_id,'generation',t.generation,'correctionId',t.correction_id,'state',t.state,'reason',t.reason) from public.player_alias_review_targets t
        where t.queue_id=page.queue_id and t.state in ('queued','running','awaiting','deferred','conflict','exhausted') order by t.serviced_at desc nulls last,t.id limit 1))
      order by published_at desc nulls last,original_id collate "C" nulls last,queue_id),'[]') into total,items from page;
  end if;
  return jsonb_build_object('snapshot',s::text,'total',total,'items',items,'nextOffset',
    case when p_offset+jsonb_array_length(items)<total then p_offset+jsonb_array_length(items) end);
end $$;

-- Only these indexed business inputs can be selected by a server-created evidence guard.
create table public.player_alias_review_dependencies(table_name text primary key, filter_keys text[] not null);
alter table public.player_alias_review_dependencies enable row level security;
revoke all on public.player_alias_review_dependencies from public,anon,authenticated,service_role;
grant select on public.player_alias_review_dependencies to service_role;
insert into public.player_alias_review_dependencies values
 ('lineup_unresolved_player_names','{id,tweet_id,normalized_name}'),
 ('line_source_snapshots','{capture_key,tweet_id,quoted_tweet_id}'),('lines_ccc','{capture_key,tweet_id,quoted_tweet_id}'),
 ('line_source_ifttt_events','{id,ifttt_key,tweet_id}'),('lines_ccc_ifttt_events','{id,ifttt_key,tweet_id}'),
 ('players','{id,lastName}'),('teams','{id,abbreviation}'),('rosters','{seasonId,playerId,teamId}'),
 ('tweet_player_memberships','{season_id,player_id,team_id}'),
 ('lineup_player_name_aliases','{normalized_alias,player_id,id}'),
 ('player_alias_rule_versions','{normalized_alias,player_id,alias_id}'),
 ('fhfh_player_identity_aliases','{normalized_alias,fhfh_player_id,id}'),('fhfh_player_identities','{id,nhl_player_id}'),
 ('tweet_pattern_review_items','{tweet_id,quoted_tweet_id,id}'),
 ('news_feed_items','{original_tweet_id,source_tweet_id,source_review_item_id,id}'),
 ('news_feed_item_players','{news_item_id,player_id}'),
 ('tweet_projection_reports','{report_date,team_id,game_id,report_key,original_source_identity}'),
 ('line_source_captures','{original_identity,id}'),('line_claim_revisions','{capture_id,team_id,game_id}'),
 ('line_entry_revisions','{game_id,team_id}'),('line_pp_decisions','{game_id,team_id}'),
 ('line_game_state_observations','{game_id}'),('games','{id,date}'),('player_alias_review_reader_editions','{reader_key,surface}');

create function public.alias_review_lock_key(t text,k text,v text) returns bigint
language sql immutable parallel safe set search_path='' as $$
  select hashtextextended(jsonb_build_array('alias-review:evidence',t,k,v)::text,0)
$$;

create function public.alias_review_fence_writer() returns trigger language plpgsql security definer set search_path='' as $$
declare keys text[]; old_row jsonb; new_row jsonb; lock_id bigint;
begin
  select filter_keys into keys from public.player_alias_review_dependencies where table_name=tg_table_name;
  if tg_op<>'INSERT' then old_row:=to_jsonb(old); end if;
  if tg_op<>'DELETE' then new_row:=to_jsonb(new); end if;
  if tg_table_name='tweet_projection_reports' and to_regprocedure('public.alias_review_projection_original(jsonb)') is not null then
    if old_row is not null then old_row:=old_row||jsonb_build_object('original_source_identity',public.alias_review_projection_original(old_row->'payload')); end if;
    if new_row is not null then new_row:=new_row||jsonb_build_object('original_source_identity',public.alias_review_projection_original(new_row->'payload')); end if;
  end if;
  -- Writers share these locks with each other. A confirmation takes exclusive predicate locks.
  for lock_id in select distinct public.alias_review_lock_key(tg_table_name,key,r->>key) from unnest(keys) k(key)
    cross join (values(old_row),(new_row)) vals(r) where r ? key order by 1
  loop perform pg_advisory_xact_lock_shared(lock_id); end loop;
  if tg_op='DELETE' then return old; end if; return new;
end $$;
do $$ declare t text; begin
  for t in select table_name from public.player_alias_review_dependencies where to_regclass(format('public.%I',table_name)) is not null loop
    execute format('create trigger alias_review_guard_write before insert or update or delete on public.%I for each row execute function public.alias_review_fence_writer()',t);
  end loop;
end $$;

create function public.alias_review_read_dependency(p_dep jsonb,p_offset integer default 0,p_limit integer default 200)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare t text:=p_dep->>'table'; keys text[]; attrs text[]; fld text; val jsonb; arglist text;
 projection text; predicates text[]:='{}'; result jsonb; relation regclass:=to_regclass(format('public.%I',t));
begin
  select filter_keys into keys from public.player_alias_review_dependencies where table_name=t;
  if relation is null or keys is null or jsonb_typeof(p_dep->'where')<>'object' or p_dep->'where'='{}'
    or jsonb_typeof(p_dep->'columns')<>'array' or p_limit not between 0 and 500 or p_offset<0 then
    raise exception using errcode='22023',message='Unsupported evidence query'; end if;
  select array_agg(attname::text) into attrs from pg_attribute where attrelid=relation and attnum>0 and not attisdropped;
  for fld,val in select * from jsonb_each(p_dep->'where') loop
    if t='tweet_projection_reports' and fld='original_source_identity' and jsonb_typeof(val)='string' then
      predicates:=array_append(predicates,format('public.alias_review_projection_original(payload)=%L',val#>>'{}')); continue;
    end if;
    if not(fld=any(keys) and fld=any(attrs)) then raise exception using errcode='22023',message='Unknown dependency filter'; end if;
    if val='null' then predicates:=array_append(predicates,format('%I is null',fld));
    elsif jsonb_typeof(val)='array' then
      select string_agg(quote_literal(value),',') into arglist from jsonb_array_elements_text(val);
      predicates:=array_append(predicates,case when arglist is null then 'false' else format('%I in (%s)',fld,arglist) end);
    else predicates:=array_append(predicates,format('%I=%L',fld,val#>>'{}')); end if;
  end loop;
  for fld in select jsonb_array_elements_text(p_dep->'columns') loop
    if not(fld=any(attrs)) then raise exception using errcode='22023',message=format('Unavailable evidence column %s.%s',t,fld); end if;
    projection:=concat_ws(',',projection,quote_ident(fld));
  end loop;
  if projection is null then raise invalid_parameter_value; end if;
  execute format($query$
    with selected as materialized (select to_jsonb(x) as value from (select %s from %s where %s) x),
    page as (select value from selected order by value limit $1 offset $2)
    select jsonb_build_object('rows',(select coalesce(jsonb_agg(value order by value),'[]') from page),
      'total',count(*),'revision',encode(sha256(convert_to(coalesce(string_agg(value::text,chr(10) order by value),''),'UTF8')),'hex')) from selected
  $query$,projection,relation,array_to_string(predicates,' and ')) into result using p_limit,p_offset;
  return result;
end $$;

create function public.alias_review_check_guards(p_guards jsonb) returns void
language plpgsql volatile security invoker set search_path='' as $$
declare guard jsonb; n bigint; current_revision text;
begin
  for n in
    select distinct public.alias_review_lock_key(g->>'table',predicate.key,v#>>'{}')
    from jsonb_array_elements(p_guards) g cross join lateral
      (select key,value from jsonb_each(g->'where') order by key limit 1) predicate
      cross join lateral jsonb_array_elements(case when jsonb_typeof(predicate.value)='array' then predicate.value else jsonb_build_array(predicate.value) end) vals(v)
    order by 1
  loop
    if not pg_try_advisory_xact_lock(n) then raise exception using errcode='55P03',message='Evidence writer active'; end if;
  end loop;
  for guard in select distinct value from jsonb_array_elements(p_guards) loop
    current_revision:=public.alias_review_read_dependency(guard,0,0)->>'revision';
    if current_revision is distinct from guard->>'revision' then raise exception using errcode='40001',message='Evidence revision changed'; end if;
  end loop;
end $$;

-- Reject a late ordinary writer even if it selected its alias scope before a reviewed save.
create function public.alias_review_rule_writer() returns trigger language plpgsql security definer set search_path='' as $$
declare version public.player_alias_rule_versions;
begin
  select * into version from public.player_alias_rule_versions where alias_id=old.id and ended_at is null;
  if found then
    if tg_op='DELETE' then raise exception using errcode='40001',message='Rule retirement requires a reviewed decision'; end if;
    if (to_jsonb(new)-'updated_at') is distinct from (to_jsonb(old)-'updated_at') then
      raise exception using errcode='40001',message='Active reviewed alias scope changed'; end if;
    new.updated_at:=old.updated_at;
  end if;
  if tg_op='DELETE' then return old; end if; return new;
end $$;
create trigger protect_grouped_alias_scope before update or delete on public.lineup_player_name_aliases
 for each row execute function public.alias_review_rule_writer();

create function public.alias_review_progress(p_actor text,p_at timestamptz default now()) returns jsonb
language sql stable security invoker set search_path='' as $$
  with local_time as (select p_at at time zone 'America/New_York' as t),
  edges as (select date_trunc('day',t-interval '7 hours')+interval '7 hours' as start_local from local_time),
  win as (select start_local at time zone 'America/New_York' as a,(start_local+interval '1 day') at time zone 'America/New_York' as b from edges),
  bounds as (select a,b,
    coalesce((select max(seq) from public.player_alias_review_queue_history where at<a),0) opening_seq,
    coalesce((select max(seq) from public.player_alias_review_queue_history where at<=p_at),0) live_seq from win),
  opening as (select h.queue_id from bounds cross join lateral public.alias_review_open_at(opening_seq) h),
  latest as (select distinct on (h.queue_id) h.* from public.player_alias_review_queue_history h,bounds where seq<=live_seq order by h.queue_id,seq desc),
  credit_kinds as (select e.*,d.actor from public.player_alias_review_events e join public.player_alias_review_decisions d on e.decision_id=d.id
    where e.kind in ('verified','ignored','rule_saved_alone') and e.at<=p_at),
  decision_credit as (select distinct on (decision_id) * from credit_kinds order by decision_id,at,effect_key),
  mention_credit as (select distinct on (queue_id) c.* from credit_kinds c,win where c.kind='verified' and c.queue_id is not null
    and c.actor->>'kind'='admin' and c.at>=a and c.at<b order by queue_id,c.at,c.effect_key),
  cohort as (select count(*) as opening,count(*) filter(where not l.open and l.disposition='verified') cleared,
    count(*) filter(where not l.open and l.disposition='ignored') ignored from opening o join latest l using(queue_id))
  select jsonb_build_object('available',(select started_at<=a from public.player_alias_review_baseline),'windowStart',a,'windowEnd',b,'asOf',p_at,
    'opening',cohort.opening,'closed',cleared+ignored,'cleared',cleared,'ignored',ignored,
    'liveMentions',(select count(*) from latest where open),'liveGroups',(select count(distinct spelling) from latest where open and spelling<>''),
    'arrivals',(select count(distinct queue_id) from public.player_alias_review_queue_history where kind='arrival' and at>=a and at<=p_at),
    'reopens',(select count(distinct queue_id) from public.player_alias_review_queue_history where kind='reopened' and at>=a and at<=p_at),
    'decisions',(select count(*) from decision_credit c where c.at>=a and c.at<b and c.actor=jsonb_build_object('kind','admin','id',p_actor)),
    'mentions',(select count(*) from mention_credit c where c.actor=jsonb_build_object('kind','admin','id',p_actor))) from win,cohort
$$;

grant update(manifest) on public.player_alias_review_previews to service_role;

create function public.alias_review_append_preview(p_id uuid,p_actor jsonb,p_offset integer,p_page jsonb,p_total integer,p_rule jsonb)
returns jsonb language plpgsql volatile security invoker set search_path='' as $$
declare draft public.player_alias_review_previews; m jsonb; n integer;
begin
  select * into strict draft from public.player_alias_review_previews where id=p_id and actor=p_actor for update;
  if draft.expires_at<clock_timestamp() then raise exception using errcode='40001',message='Preview expired'; end if;
  m:=draft.manifest; n:=jsonb_array_length(m->'targets');
  if n=p_offset and not (m->>'complete')::boolean then
    if jsonb_typeof(p_page)<>'array' or jsonb_array_length(p_page)>50 or p_total<>(m->>'total')::integer
      or n+jsonb_array_length(p_page)>p_total or (n<p_total and jsonb_array_length(p_page)=0) then raise invalid_parameter_value; end if;
    m:=m||jsonb_build_object('targets',(m->'targets')||p_page,'complete',n+jsonb_array_length(p_page)=p_total,
      'reusable',coalesce(nullif(m->'reusable','null'),nullif(p_rule,'null'),'null'));
    if (m->>'complete')::boolean then
      m:=m||jsonb_build_object('counts',(select jsonb_build_object(
        'eligible',count(*) filter(where t->>'classification'='eligible'),
        'held',count(*) filter(where t->>'classification'='held'),
        'unchanged',count(*) filter(where t->>'classification'='unchanged'),
        'unavailable',count(*) filter(where t->>'classification'='unavailable'))
        from jsonb_array_elements(m->'targets') t));
    end if;
    update public.player_alias_review_previews set manifest=m where id=p_id;
  end if;
  return (m-'targets')||jsonb_build_object('processed',jsonb_array_length(m->'targets'));
end $$;

create function public.alias_review_confirm(p_id uuid,p_actor jsonb,p_key uuid) returns jsonb
language plpgsql volatile security invoker set search_path='' as $$
declare d public.player_alias_review_decisions; draft public.player_alias_review_previews; m jsonb; req jsonb;
  task jsonb; guards jsonb; rule jsonb; q public.lineup_unresolved_player_names; a public.lineup_player_name_aliases;
  decision uuid:=gen_random_uuid(); alias_id uuid; version public.player_alias_rule_versions; target uuid;
  intents integer:=0; mode text; normalized text; needs_rule boolean; now_at timestamptz;
begin
  perform pg_advisory_xact_lock(hashtextextended('alias-review:confirm',0));
  select * into d from public.player_alias_review_decisions where actor=p_actor and idempotency_key=p_key;
  if found then
    if d.preview_id<>p_id then raise exception using errcode='40001',message='Different request for this key'; end if;
    return jsonb_build_object('decisionId',d.id,'reused',true); end if;
  select * into strict draft from public.player_alias_review_previews where id=p_id and actor=p_actor for update;
  if p_key::text is distinct from draft.manifest->>'idempotencyKey' then
    raise exception using errcode='40001',message='The confirmation key does not belong to this preview'; end if;
  select * into d from public.player_alias_review_decisions where preview_id=p_id;
  if found then return jsonb_build_object('decisionId',d.id,'reused',true); end if;
  m:=draft.manifest; req:=draft.request; mode:=req->>'mode';
  if not coalesce((m->>'complete')::boolean,false) or draft.expires_at<clock_timestamp() then
    raise exception using errcode='40001',message='Incomplete or expired preview'; end if;
  if mode='undo' then return public.alias_review_confirm_undo(draft.id,p_actor,p_key); end if;
  if p_actor->>'kind'='link' and (req->>'scope'<>'pending' or mode not in ('mention','ignore','defer') or
      p_actor->>'id' is distinct from req->>'queueId') then raise insufficient_privilege; end if;
  needs_rule:=mode in ('save','save_apply','replace'); rule:=m->'reusable';
  if needs_rule and (rule is null or rule='null') then raise exception using errcode='40001',message='Reusable evidence missing'; end if;
  if mode not in ('save','replace') and not exists(select from jsonb_array_elements(m->'targets') t where t->>'classification'='eligible') then
    raise exception using errcode='22023',message='No eligible targets to apply'; end if;
  select coalesce(jsonb_agg(distinct g.value),'[]') into guards from
    (select t->'guards' gs from jsonb_array_elements(m->'targets') t where t->>'classification'='eligible'
     union all select r->'guards' from jsonb_array_elements(m->'targets') t cross join lateral jsonb_array_elements(t->'readers') r where t->>'classification'='eligible'
     union all select rule->'guards' where needs_rule) sets cross join lateral jsonb_array_elements(gs) g;
  perform public.alias_review_check_guards(guards);
  for task in select value from jsonb_array_elements(m->'targets') where value->>'classification'='eligible' and value->>'queueId' is not null order by value->>'queueId' loop
    select * into q from public.lineup_unresolved_player_names where id=(task->>'queueId')::uuid for update;
    if not found or q.updated_at<>(task->>'revision')::timestamptz or
       exists(select 1 from public.player_alias_review_targets t where t.queue_id=q.id and t.state in ('queued','running','awaiting','deferred','exhausted','conflict')
         and not coalesce((mode='mention' and p_actor->>'kind'='admin' and nullif(btrim(req->>'reason'),'') is not null
          and t.id::text=task#>>'{supersedesTarget,id}' and t.generation=(task#>>'{supersedesTarget,generation}')::int
          and t.state=task#>>'{supersedesTarget,state}' and t.state in ('conflict','exhausted')),false)) then
      raise exception using errcode='40001',message='Approved occurrence or outstanding decision changed'; end if;
  end loop;
  now_at:=clock_timestamp();
  if needs_rule then
    normalized:=rule->>'normalized';
    select * into a from public.lineup_player_name_aliases where normalized_alias=normalized and player_id=(rule->>'playerId')::int for update;
    if mode='replace' then
      if p_actor->>'kind'<>'admin' or nullif(btrim(req->>'reason'),'') is null then raise insufficient_privilege; end if;
      if a.id is null or a.source='grouped_review_retired' or a.id::text is distinct from rule#>>'{existing,aliasId}'
        or a.updated_at is distinct from (rule#>>'{existing,updatedAt}')::timestamptz or
        (a.team_id is not distinct from (rule->>'teamId')::int and a.position_group is not distinct from rule->>'positionGroup')
        then raise exception using errcode='40001',message='The previous scope no longer matches this replacement'; end if;
      update public.player_alias_rule_versions set ended_at=now_at,ended_by=decision where player_alias_rule_versions.alias_id=a.id and ended_at is null returning * into version;
      if not found then
        -- Preserve the prior manual scope and its proven effective clock as part of this authorized replacement.
        version.alias_id:=a.id; version.normalized_alias:=a.normalized_alias;version.player_id:=a.player_id;
        version.effective_at:=a.updated_at;version.ended_at:=now_at;
        version.rule:=jsonb_build_object('alias',a.alias,'normalized',a.normalized_alias,'playerName',a.player_name,
          'playerId',a.player_id,'teamId',a.team_id,'positionGroup',a.position_group,'priorSource',a.source);
      end if;
      update public.lineup_player_name_aliases set alias=rule->>'alias',player_name=rule->>'playerName',
        team_id=(rule->>'teamId')::int,position_group=rule->>'positionGroup',source='grouped_review',updated_at=now_at
        where id=a.id returning id into alias_id;
      a.id:=null;
    elsif found and a.source='grouped_review_retired' then
      update public.lineup_player_name_aliases set alias=rule->>'alias',player_name=rule->>'playerName',team_id=(rule->>'teamId')::int,
        position_group=rule->>'positionGroup',source='grouped_review',updated_at=now_at where id=a.id returning id into alias_id;
      a.id:=null;
    elsif found then
      if a.team_id is distinct from (rule->>'teamId')::int or a.position_group is distinct from rule->>'positionGroup' then
        raise exception using errcode='40001',message='Retire the old scope before replacing it'; end if;
      alias_id:=a.id;
    else
      insert into public.lineup_player_name_aliases(alias,normalized_alias,player_id,player_name,team_id,position_group,source,updated_at,created_at)
        values(rule->>'alias',normalized,(rule->>'playerId')::int,rule->>'playerName',(rule->>'teamId')::int,rule->>'positionGroup','grouped_review',now_at,now_at)
        returning id into alias_id;
    end if;
  end if;
  insert into public.player_alias_review_decisions(id,preview_id,actor,scope,mode,player_id,idempotency_key,alias_id,reason)
    values(decision,p_id,p_actor,req->>'scope',mode,(req->>'playerId')::bigint,p_key,alias_id,req->>'reason');
  insert into public.player_alias_review_events(effect_key,decision_id,kind) values(decision||':recorded',decision,'recorded');
  if needs_rule then
    if mode='replace' then
      if version.id is null then
        insert into public.player_alias_rule_versions(alias_id,decision_id,normalized_alias,player_id,rule,effective_at,ended_at,ended_by)
          values(alias_id,decision,normalized,(rule->>'playerId')::bigint,version.rule,version.effective_at,now_at,decision);
      end if;
      insert into public.player_alias_review_events(effect_key,decision_id,kind,data)
        values(decision||':replaced',decision,'rule_replaced',jsonb_build_object('old',version.rule,'new',rule,'at',now_at));
    end if;
    if a.id is null then
      insert into public.player_alias_rule_versions(alias_id,decision_id,normalized_alias,player_id,rule,effective_at)
        values(alias_id,decision,normalized,(rule->>'playerId')::int,rule,now_at);
    end if;
    insert into public.player_alias_review_events(effect_key,decision_id,kind,data) values(decision||':rule',decision,
      case when mode in ('save','replace') and a.id is null then 'rule_saved_alone' when a.id is null then 'rule_saved' else 'rule_unchanged' end,jsonb_build_object('aliasId',alias_id));
  end if;
  if mode not in ('save','replace') then
    for task in select value from jsonb_array_elements(m->'targets') where value->>'classification'='eligible' loop
      if task ? 'supersedesTarget' then
        update public.player_alias_review_targets set generation=generation+1,state='superseded',reason='Superseded by a fresh approved mention review'
          where id=(task#>>'{supersedesTarget,id}')::uuid and queue_id=(task->>'queueId')::uuid
          and generation=(task#>>'{supersedesTarget,generation}')::int and state in ('exhausted','conflict');
        if not found then raise serialization_failure; end if;
        insert into public.player_alias_review_events(effect_key,decision_id,queue_id,kind,data)
          values(decision||':superseded',decision,(task->>'queueId')::uuid,'superseded',task->'supersedesTarget');
      end if;
      -- Combined save authorizes this one alias transition. Freeze its new revision only
      -- after the old revision passed under the predicate fence. Preserve the preview verbatim.
      if needs_rule and a.id is null then
        task:=jsonb_set(task,'{guards}',coalesce((select jsonb_agg(case when g->>'table' in ('lineup_player_name_aliases','player_alias_rule_versions')
          then g||jsonb_build_object('revision',public.alias_review_read_dependency(g,0,0)->>'revision') else g end)
          from jsonb_array_elements(task->'guards') g),'[]'));
      end if;
      insert into public.player_alias_review_targets(decision_id,target_key,queue_id,frozen,state,reason)
        values(decision,task->>'key',(task->>'queueId')::uuid,task,
          case mode when 'ignore' then 'ignored' when 'defer' then 'skipped' else 'queued' end,
          case mode when 'defer' then coalesce(req->>'reason','Left open for more evidence') end) returning id into target;
      if mode='ignore' then
        update public.player_alias_review_targets set prior_row=(select to_jsonb(u) from public.lineup_unresolved_player_names u where u.id=(task->>'queueId')::uuid) where id=target;
        update public.lineup_unresolved_player_names set status='ignored',updated_at=clock_timestamp()
          where id=(task->>'queueId')::uuid and updated_at=(task->>'revision')::timestamptz returning * into strict q;
        update public.player_alias_review_targets set written_row=to_jsonb(q) where id=target;
        perform public.alias_review_record_queue(to_jsonb(q),'ignored','ignored');
        insert into public.player_alias_review_events(effect_key,decision_id,target_id,queue_id,kind,data)
          values(target||':ignored',decision,target,q.id,'ignored',jsonb_build_object('revision',q.updated_at));
      elsif mode='defer' then
        insert into public.player_alias_review_events(effect_key,decision_id,target_id,queue_id,kind)
          values(target||':deferred',decision,target,(task->>'queueId')::uuid,'deferred');
      else
        intents:=intents+1;
        if task->>'queueId' is not null then select * into strict q from public.lineup_unresolved_player_names where id=(task->>'queueId')::uuid;
          perform public.alias_review_record_queue(to_jsonb(q),'queued'); end if;
      end if;
    end loop;
  end if;
  if intents>0 then
    insert into public.tweet_pipeline_jobs(job_key,payload) values('alias-decision:'||decision,jsonb_build_object('decisionId',decision));
  end if;
  return jsonb_build_object('decisionId',decision,'targets',intents,'reused',false);
end $$;

create function public.alias_review_claim(p_owner uuid) returns jsonb language plpgsql volatile security invoker set search_path='' as $$
declare j public.tweet_pipeline_jobs; result jsonb; decision uuid;
begin
  select * into j from public.tweet_pipeline_jobs where job_key like 'alias-decision:%' and status<>'complete'
    and next_attempt_at<=clock_timestamp() and (status<>'running' or lease_expires_at<=clock_timestamp())
    order by next_attempt_at,updated_at,job_key for update skip locked limit 1;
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

create function public.alias_review_owned(p_id uuid,p_generation integer,p_owner uuid)
returns public.player_alias_review_targets language plpgsql volatile security invoker set search_path='' as $$
declare t public.player_alias_review_targets; d uuid;
begin
  select decision_id into strict d from public.player_alias_review_targets where id=p_id;
  perform from public.tweet_pipeline_jobs where job_key='alias-decision:'||d and owner=p_owner and status='running' and lease_expires_at>clock_timestamp() for update;
  if not found then raise exception using errcode='40001',message='Worker lease changed'; end if;
  select * into strict t from public.player_alias_review_targets where id=p_id and generation=p_generation for update;
  return t;
end $$;

create function public.alias_review_attempt(p_id uuid,p_generation integer,p_owner uuid)
returns jsonb language plpgsql volatile security invoker set search_path='' as $$
declare t public.player_alias_review_targets:=public.alias_review_owned(p_id,p_generation,p_owner);
begin
  if t.state not in ('queued','running','awaiting','deferred') or t.attempts>=8 or t.due_at>clock_timestamp() then return null; end if;
  update public.player_alias_review_targets set state='running',attempts=attempts+1,serviced_at=clock_timestamp()
    where id=t.id returning * into strict t;
  insert into public.player_alias_review_events(effect_key,decision_id,target_id,queue_id,kind,data)
    values(format('%s:attempted:%s:%s',t.id,t.generation,t.attempts),t.decision_id,t.id,t.queue_id,'attempted',
      jsonb_build_object('generation',t.generation,'attempt',t.attempts));
  return to_jsonb(t);
end $$;

create function public.alias_review_correct(p_id uuid,p_generation integer,p_owner uuid,p_effects jsonb)
returns jsonb language plpgsql volatile security invoker set search_path='' as $$
declare t public.player_alias_review_targets:=public.alias_review_owned(p_id,p_generation,p_owner);
  d public.player_alias_review_decisions; c uuid:=gen_random_uuid(); item jsonb; orig jsonb; guards jsonb;
  q public.lineup_unresolved_player_names; before_row jsonb; written jsonb; old_target public.player_alias_review_targets;
begin
  if t.correction_id is not null then return jsonb_build_object('correctionId',t.correction_id,'reused',true); end if;
  if t.state<>'running' or jsonb_typeof(p_effects)<>'array' then raise exception using errcode='40001',message='Inactive target'; end if;
  select * into strict d from public.player_alias_review_decisions where id=t.decision_id;
  orig:=t.frozen->'original';
  select coalesce(jsonb_agg(distinct val),'[]') into guards from
    (select value val from jsonb_array_elements(t.frozen->'guards')
     union all select g.value from jsonb_array_elements(t.frozen->'readers') r cross join lateral jsonb_array_elements(r->'guards') g) s;
  perform public.alias_review_check_guards(guards);
  if d.mode='undo' then
    select * into strict old_target from public.player_alias_review_targets where id=(t.frozen->>'priorTarget')::uuid;
    if old_target.correction_id is distinct from (t.frozen->>'priorCorrection')::uuid then raise serialization_failure; end if;
  end if;
  if t.queue_id is not null then
    select * into strict q from public.lineup_unresolved_player_names where id=t.queue_id for update;
    if q.updated_at is distinct from (t.frozen->>'revision')::timestamptz then raise exception using errcode='40001',message='Queue write has no matching revision'; end if;
    before_row:=to_jsonb(q);
    if d.mode='undo' then
      if to_jsonb(q)<>old_target.written_row or old_target.prior_row is null then raise serialization_failure; end if;
      update public.lineup_unresolved_player_names set status=old_target.prior_row->>'status',
        resolved_player_id=(old_target.prior_row->>'resolved_player_id')::int,resolved_alias_id=(old_target.prior_row->>'resolved_alias_id')::uuid,
        updated_at=clock_timestamp() where id=t.queue_id and updated_at=q.updated_at returning * into strict q;
    else
      update public.lineup_unresolved_player_names set status='resolved',resolved_player_id=d.player_id,resolved_alias_id=d.alias_id,
        updated_at=clock_timestamp() where id=t.queue_id and updated_at=q.updated_at returning * into strict q;
    end if;
    written:=to_jsonb(q);
  end if;
  insert into public.player_alias_review_corrections(id,target_id,player_id,original,effects) values(c,t.id,d.player_id,orig,p_effects);
  for item in select value from jsonb_array_elements(p_effects) loop
    if not exists(select from jsonb_array_elements(t.frozen->'readers') r where r->>'surface'=item->>'surface' and r->>'key'=item->>'key') then
      raise exception using errcode='22023',message='Effect outside reader manifest'; end if;
    insert into public.player_alias_review_reader_editions(correction_id,surface,reader_key,before,after,supersedes_correction_id)
      values(c,item->>'surface',item->>'key',item->'before',item->'after',case when d.mode='undo' then old_target.correction_id end);
  end loop;
  update public.player_alias_review_targets set prior_row=before_row,written_row=written,correction_id=c,state='awaiting',reason='Awaiting reader verification' where id=t.id;
  insert into public.player_alias_review_events(effect_key,decision_id,target_id,queue_id,kind,data)
    values(t.id||':correction',d.id,t.id,t.queue_id,'reprocessed',jsonb_build_object('correctionId',c,'queueId',t.queue_id,'writtenRevision',written->>'updated_at'));
  return jsonb_build_object('correctionId',c,'reused',false);
end $$;

create function public.alias_review_finish_target(p_id uuid,p_generation integer,p_owner uuid,p_state text,p_reason text,p_witness jsonb)
returns jsonb language plpgsql volatile security invoker set search_path='' as $$
declare t public.player_alias_review_targets:=public.alias_review_owned(p_id,p_generation,p_owner);
  q public.lineup_unresolved_player_names; d public.player_alias_review_decisions; kind text; rs jsonb; witness jsonb;
begin
  if t.state in ('verified','reopened','superseded','ignored','skipped') then return jsonb_build_object('state',t.state,'newClears',0); end if;
  if p_state not in ('awaiting','verified','conflict','deferred','skipped') then raise invalid_parameter_value; end if;
  select * into strict d from public.player_alias_review_decisions where id=t.decision_id;
  if p_state='verified' and not exists(select 1 from public.player_alias_review_corrections c where c.id=t.correction_id and c.target_id=t.id) then
    p_state:='awaiting';p_reason:='Awaiting verification — no matching correction';
  end if;
  if p_state='verified' then
    if jsonb_typeof(p_witness)<>'array' or jsonb_array_length(p_witness)<>jsonb_array_length(t.frozen->'readers')
      or not exists(select from jsonb_array_elements(t.frozen->'readers') r where r->>'surface'='news')
      or not exists(select from jsonb_array_elements(t.frozen->'readers') r where r->>'surface'='lines') then raise invalid_parameter_value; end if;
    for rs in select value from jsonb_array_elements(t.frozen->'readers') loop
      select w into strict witness from jsonb_array_elements(p_witness) w where w->>'key'=rs->>'key' and w->>'surface'=rs->>'surface'
        and w->>'state'='verified' and w->>'correctionId'=t.correction_id::text and nullif(w->>'revision','') is not null;
      if (witness->>'changes')::integer is distinct from (case when rs->>'outcome'='change' and d.mode<>'undo' then 1 else 0 end) then raise invalid_parameter_value; end if;
      if nullif(rs#>'{expected,after}','null'::jsonb) is not null and not exists(
        select 1 from jsonb_array_elements(case when jsonb_typeof(witness->'guards')='array' then witness->'guards' else '[]'::jsonb end) g
        where g->>'table'='player_alias_review_reader_editions'
          and g#>>'{where,reader_key}'=rs->>'key' and g#>>'{where,surface}'=rs->>'surface'
          and g->'columns' @> '["correction_id","reader_key","surface","before","after","supersedes_correction_id","created_at"]'::jsonb) then
        p_state:='awaiting';p_reason:='Awaiting verification — no matching reader edition frontier';exit;
      end if;
    end loop;
    if t.queue_id is not null then
      select * into q from public.lineup_unresolved_player_names where id=t.queue_id for update;
      if t.written_row is null then p_state:='awaiting';p_reason:='Awaiting verification — no matching write';
      elsif not found or to_jsonb(q) is distinct from t.written_row then p_state:='conflict';p_reason:='Conflict — new preview required'; end if;
    end if;
  end if;
  if p_state='verified' then
    -- A reader can change after returning a good response and before the queue transaction.
    -- Fence the exact versions that authorized the effect and the edition frontier observed on readback.
    begin
      perform public.alias_review_check_guards(coalesce((select jsonb_agg(distinct g) from (
        select value g from jsonb_array_elements(t.frozen->'guards') where value->>'table'<>'player_alias_review_reader_editions'
        union all select g.value from jsonb_array_elements(t.frozen->'readers') r cross join lateral jsonb_array_elements(r->'guards') g
          where g.value->>'table'<>'player_alias_review_reader_editions'
        union all select g.value from jsonb_array_elements(p_witness) w cross join lateral jsonb_array_elements(w->'guards') g) ver),'[]'));
    exception when serialization_failure or lock_not_available or deadlock_detected then
      p_state:='conflict';p_reason:='Conflict — reader or source changed before verification committed';
    end;
  end if;
  if p_state='verified' then
    kind:=case when d.mode='undo' and t.queue_id is null then 'history_reverted' when d.mode='undo' then 'reopened' when t.queue_id is null then 'history_verified' else 'verified' end;
    update public.player_alias_review_targets set state=case when d.mode='undo' then 'reopened' else 'verified' end,reason=p_reason where id=t.id;
    insert into public.player_alias_review_events(effect_key,decision_id,target_id,queue_id,kind,data)
      values(t.id||':terminal',d.id,t.id,t.queue_id,kind,jsonb_build_object('correctionId',t.correction_id,'readers',p_witness));
    if t.queue_id is not null then perform public.alias_review_record_queue(to_jsonb(q),kind,case when d.mode='undo' then 'open' else 'verified' end); end if;
    return jsonb_build_object('state',kind,'newClears',(kind='verified')::int);
  end if;
  if p_state in ('awaiting','deferred') and t.attempts>=8 then p_state:='exhausted'; end if;
  update public.player_alias_review_targets set state=p_state,reason=p_reason,
    due_at=clock_timestamp()+make_interval(secs=>least(1800,5*(2^least(t.attempts,8))::integer)) where id=t.id;
  insert into public.player_alias_review_events(effect_key,decision_id,target_id,queue_id,kind,data)
    values(format('%s:%s:%s:%s',t.id,p_generation,t.attempts,p_state),d.id,t.id,t.queue_id,p_state,
      jsonb_build_object('reason',p_reason,'readers',p_witness)) on conflict do nothing;
  return jsonb_build_object('state',p_state,'newClears',0);
end $$;
create function public.alias_review_finish_job(p_key text,p_owner uuid) returns boolean language plpgsql volatile security invoker set search_path='' as $$
declare due timestamptz; decision uuid;
begin
  select (payload->>'decisionId')::uuid into strict decision from public.tweet_pipeline_jobs where job_key=p_key and owner=p_owner
   and status='running' and lease_expires_at>clock_timestamp() for update;
  select min(due_at) into due from public.player_alias_review_targets where decision_id=decision and state in ('queued','running','deferred','awaiting') and attempts<8;
  update public.tweet_pipeline_jobs set status=case when due is null then 'complete' else 'pending' end,owner=null,lease_expires_at=null,
    next_attempt_at=greatest(coalesce(due,clock_timestamp()),clock_timestamp()+interval '1 second'),updated_at=clock_timestamp() where job_key=p_key;
  return true;
end $$;

create function public.alias_review_retry(p_target uuid,p_actor jsonb,p_reason text) returns boolean language plpgsql volatile security invoker set search_path='' as $$
declare t public.player_alias_review_targets; gen integer;
begin
  if p_actor->>'kind'<>'admin' or nullif(btrim(p_reason),'') is null then raise insufficient_privilege; end if;
  select * into strict t from public.player_alias_review_targets where id=p_target for update;
  if t.state not in ('exhausted','deferred','awaiting') then return false; end if;
  gen:=t.generation+1;
  update public.player_alias_review_targets set generation=gen,attempts=0,due_at=clock_timestamp(),state='queued',reason=p_reason where id=p_target;
  update public.tweet_pipeline_jobs set status='pending',next_attempt_at=clock_timestamp(),owner=null,lease_expires_at=null where job_key='alias-decision:'||t.decision_id;
  insert into public.player_alias_review_events(effect_key,decision_id,target_id,queue_id,kind,data) values(t.id||':retry:'||gen,t.decision_id,t.id,t.queue_id,
    'retry',jsonb_build_object('actor',p_actor,'reason',p_reason));
  return true;
end $$;

create function public.alias_review_undo_targets(p_decision uuid,p_offset integer,p_limit integer) returns jsonb
language sql stable security invoker set search_path='' as $$
  select coalesce(jsonb_agg(result order by target_key),'[]') from (
    select t.target_key,t.frozen||jsonb_build_object('guards','[]'::jsonb,'priorTarget',t.id,'priorCorrection',t.correction_id,
      'priorGeneration',t.generation,'priorState',t.state,'revision',coalesce(q.updated_at::text,t.frozen->>'revision'),
      'classification',case when t.state in ('reopened','superseded','skipped') then 'unchanged'
        when t.queue_id is not null and (q.id is null or (t.written_row is not null and to_jsonb(q)<>t.written_row)
          or (t.written_row is null and q.updated_at<>(t.frozen->>'revision')::timestamptz)) then 'held' else 'eligible' end,
      'reason',case when t.written_row is not null and t.queue_id is not null and to_jsonb(q) is distinct from t.written_row then 'A later edit owns this mention.'
        when t.correction_id is null then 'Cancel outstanding work or reverse the owned disposition.' else 'Revert the recorded fields and verify the reader.' end) result
    from public.player_alias_review_targets t left join public.lineup_unresolved_player_names q on q.id=t.queue_id
    where t.decision_id=p_decision order by t.target_key limit p_limit offset p_offset) changes
$$;

create function public.alias_review_confirm_undo(p_id uuid,p_actor jsonb,p_key uuid) returns jsonb language plpgsql volatile security invoker set search_path='' as $$
declare draft public.player_alias_review_previews; prior public.player_alias_review_decisions; ver public.player_alias_rule_versions;
  former public.player_alias_rule_versions; prior_t public.player_alias_review_targets; d uuid:=gen_random_uuid(); task jsonb; q public.lineup_unresolved_player_names;
  id_new uuid; total integer:=0; guards jsonb; pending integer:=0; revoked boolean:=false;
begin
  if p_actor->>'kind'<>'admin' then raise insufficient_privilege; end if;
  select * into strict draft from public.player_alias_review_previews where actor=p_actor and id=p_id for update;
  if draft.request->>'mode'<>'undo' or not coalesce((draft.manifest->>'complete')::boolean,false)
    or draft.expires_at<=clock_timestamp() or nullif(btrim(draft.request->>'reason'),'') is null then raise invalid_parameter_value; end if;
  perform pg_advisory_xact_lock(hashtextextended('alias-review:undo:'||(draft.request->>'decisionId'),0));
  select * into strict prior from public.player_alias_review_decisions where id=(draft.request->>'decisionId')::uuid;
  if prior.mode='undo' then raise exception using errcode='22023',message='Re-apply through a fresh identity preview'; end if;
  select coalesce(jsonb_agg(distinct g.value),'[]') into guards from
    (select t->'guards' gs from jsonb_array_elements(draft.manifest->'targets') t where t->>'classification'='eligible'
     union all select r->'guards' from jsonb_array_elements(draft.manifest->'targets') t cross join lateral jsonb_array_elements(t->'readers') r
       where t->>'classification'='eligible' and t->>'priorCorrection' is not null) sets cross join lateral jsonb_array_elements(gs) g;
  perform public.alias_review_check_guards(guards);
  insert into public.player_alias_review_decisions(id,preview_id,actor,scope,mode,player_id,idempotency_key,supersedes,reason)
    values(d,p_id,p_actor,prior.scope,'undo',prior.player_id,p_key,prior.id,draft.request->>'reason');
  select * into ver from public.player_alias_rule_versions where decision_id=prior.id and ended_at is null for update;
  if found then
    update public.player_alias_rule_versions set ended_at=clock_timestamp(),ended_by=d where id=ver.id;
    update public.lineup_player_name_aliases set source='grouped_review_retired',updated_at=clock_timestamp()
     where id=ver.alias_id and source='grouped_review' and normalized_alias=ver.normalized_alias and player_id=ver.player_id
       and team_id is not distinct from (ver.rule->>'teamId')::integer and position_group is not distinct from ver.rule->>'positionGroup';
    if not found then raise serialization_failure; end if;
    if prior.mode='replace' then
      select * into strict former from public.player_alias_rule_versions where ended_by=prior.id and alias_id=ver.alias_id;
      update public.lineup_player_name_aliases set alias=former.rule->>'alias',team_id=(former.rule->>'teamId')::int,
        position_group=former.rule->>'positionGroup',source='grouped_review',updated_at=clock_timestamp() where id=ver.alias_id;
      insert into public.player_alias_rule_versions(alias_id,decision_id,normalized_alias,player_id,rule,effective_at)
        values(ver.alias_id,d,former.normalized_alias,former.player_id,former.rule,clock_timestamp());
    end if;
    revoked:=true;
    insert into public.player_alias_review_events(effect_key,decision_id,kind,data) values(d||':revoked',d,'rule_revoked',jsonb_build_object('version',ver.id));
  end if;
  for task in select value from jsonb_array_elements(draft.manifest->'targets') order by value->>'key' loop
    if task->>'classification'<>'eligible' then continue; end if;
    select * into strict prior_t from public.player_alias_review_targets where id=(task->>'priorTarget')::uuid and decision_id=prior.id for update;
    if prior_t.generation<>(task->>'priorGeneration')::int or prior_t.state<>task->>'priorState' or
       prior_t.correction_id is distinct from (task->>'priorCorrection')::uuid then raise serialization_failure; end if;
    if prior_t.queue_id is not null then
      select * into strict q from public.lineup_unresolved_player_names where id=prior_t.queue_id for update;
      if q.updated_at<>(task->>'revision')::timestamptz or (prior_t.written_row is not null and to_jsonb(q)<>prior_t.written_row)
        then raise serialization_failure; end if;
    end if;
    update public.player_alias_review_targets set generation=generation+1,state='superseded',reason='Superseded by reviewed undo' where id=prior_t.id;
    if prior_t.correction_id is null then
      if prior_t.state='ignored' and prior_t.written_row is not null then
        update public.lineup_unresolved_player_names set status=prior_t.prior_row->>'status',updated_at=clock_timestamp()
          where id=prior_t.queue_id and updated_at=q.updated_at returning * into strict q;
      end if;
      if q.id is not null then perform public.alias_review_record_queue(to_jsonb(q),'cancelled'); end if;
      insert into public.player_alias_review_events(effect_key,decision_id,target_id,queue_id,kind,data)
        values(d||':cancel:'||prior_t.id,d,prior_t.id,prior_t.queue_id,'cancelled',jsonb_build_object('prior',prior_t.id));
    else
      insert into public.player_alias_review_targets(decision_id,target_key,queue_id,frozen)
        values(d,prior_t.target_key,prior_t.queue_id,task) returning id into id_new;
      if prior_t.queue_id is not null then perform public.alias_review_record_queue(to_jsonb(q),'undo_pending'); end if;
      pending:=pending+1;
    end if;
    total:=total+1;
  end loop;
  if total=0 and not revoked then raise exception using errcode='40001',message='No still-owned effect to undo'; end if;
  if pending>0 then insert into public.tweet_pipeline_jobs(job_key,payload) values('alias-decision:'||d,jsonb_build_object('decisionId',d)); end if;
  insert into public.player_alias_review_events(effect_key,decision_id,kind,data)
    values(d||':recorded',d,'recorded',jsonb_build_object('supersedes',prior.id,'targets',total,'revoked',revoked));
  return jsonb_build_object('decisionId',d,'targets',total,'reused',false);
end $$;

create index player_alias_rule_versions_team_time on public.player_alias_rule_versions(((rule->>'teamId')::int),effective_at,ended_at);
create function public.alias_review_rules_at(p_teams integer[],p_at timestamptz,p_offset integer,p_limit integer)
returns table(alias text,player_id bigint,team_id integer,position_group text,source text,created_at timestamptz,updated_at timestamptz)
language sql stable security invoker set search_path='' as $$
 select rule->>'alias',v.player_id,(rule->>'teamId')::int,rule->>'positionGroup',coalesce(rule->>'priorSource','grouped_review'),effective_at,effective_at
 from public.player_alias_rule_versions v where (rule->>'teamId')::int=any(p_teams) and effective_at<=p_at and (ended_at is null or ended_at>p_at)
 order by id limit least(greatest(p_limit,0),1000) offset greatest(p_offset,0)
$$;

create index player_alias_review_capture_rows on public.lineup_unresolved_player_names((metadata->>'captureKey'),source);
create function public.alias_review_source_clock_change() returns trigger language plpgsql security definer set search_path='' as $$
declare q record; old_key text; old_source text; new_key text; new_source text;
begin
  if tg_op<>'INSERT' then old_key:=old.capture_key;old_source:=old.source; end if;
  if tg_op<>'DELETE' then new_key:=new.capture_key;new_source:=new.source; end if;
  for q in select * from public.lineup_unresolved_player_names
    where (metadata->>'captureKey'=old_key and source=old_source)
       or (metadata->>'captureKey'=new_key and source=new_source)
    order by id loop
    perform public.alias_review_record_queue(to_jsonb(q),'source');
  end loop;
  if tg_op='DELETE' then return old; end if;return new;
end $$;
create trigger alias_review_source_clock after insert or update of capture_key,source,tweet_posted_at,quoted_tweet_id,tweet_id,primary_text_source,
  raw_text,quoted_raw_text,raw_payload,source_handle,quoted_author_handle,source_url,tweet_url,quoted_tweet_url,detected_league,nhl_filter_status,observed_at,metadata or delete
  on public.line_source_snapshots for each row execute function public.alias_review_source_clock_change();
create trigger alias_review_source_clock after insert or update of capture_key,source,tweet_posted_at,quoted_tweet_id,tweet_id,primary_text_source,
  raw_text,quoted_raw_text,raw_payload,source_handle,quoted_author_handle,source_url,tweet_url,quoted_tweet_url,detected_league,nhl_filter_status,observed_at,metadata or delete
  on public.lines_ccc for each row execute function public.alias_review_source_clock_change();

create function public.alias_review_spelling_distance(a text,b text) returns integer language plpgsql immutable strict parallel safe set search_path='' as $$
declare prev integer[]; curr integer[]; i integer; j integer; width integer:=length(b);
begin
  if greatest(length(a),width)>80 or abs(length(a)-width)>3 then return 81; end if;
  select array_agg(n order by n) into prev from generate_series(0,width) n;
  for i in 1..length(a) loop
    curr:=array[i];
    for j in 1..width loop
      curr:=array_append(curr,least(prev[j+1]+1,curr[j]+1,prev[j]+(substr(a,i,1)<>substr(b,j,1))::int));
    end loop;
    prev:=curr;
  end loop;
  return prev[width+1];
end $$;
create function public.alias_review_related(p_name text,p_snapshot bigint default null) returns jsonb
language sql stable security invoker set search_path='' as $$
  with names as (select spelling,count(*) mentions,count(distinct original_id) posts,max(published_at) newest
    from public.alias_review_open_at(coalesce(p_snapshot,(select max(seq) from public.player_alias_review_queue_history),0))
    where length(p_name) between 4 and 80 and spelling<>p_name and left(spelling,1)=left(p_name,1)
      and abs(length(p_name)-length(spelling))<=2 group by spelling), ranked as (
    select *,public.alias_review_spelling_distance(p_name,spelling) dist from names)
  select coalesce(jsonb_agg(to_jsonb(matches)-'dist' order by dist,spelling),'[]') from
    (select * from ranked where dist<=case when length(p_name)>=10 then 3 when length(p_name)>=7 then 2 else 1 end
       order by dist,spelling limit 5) matches
$$;
create function public.alias_review_briefing(p_at timestamptz default now()) returns jsonb
language sql stable security invoker set search_path='' as $$
  with progress as (select public.alias_review_progress('',p_at) as value), recent as (
    select e.* from public.player_alias_review_events e,progress where e.at>=(value->>'windowStart')::timestamptz and e.at<=p_at)
  select jsonb_build_object('windowStart',value->'windowStart','liveMentions',value->'liveMentions','liveGroups',value->'liveGroups',
    'decisions',(select count(*) from recent where kind='recorded'),
    'workerAttempts',(select count(*) from recent where kind='attempted'),
    'verifiedMentions',(select count(distinct queue_id) from recent where kind='verified'),
    'readerChanges',(select coalesce(sum((r->>'changes')::integer),0) from recent cross join lateral jsonb_array_elements(data->'readers') r where kind in ('verified','history_verified')),
    'awaiting',(select count(*) from public.player_alias_review_targets where state in ('queued','running','awaiting','deferred')),
    'failed',(select count(*) from public.player_alias_review_targets where state in ('exhausted','conflict'))) from progress
$$;

create function public.alias_review_bump_queue_revision() returns trigger language plpgsql set search_path='' as $$
begin
  if new is distinct from old and new.updated_at<=old.updated_at then new.updated_at:=greatest(clock_timestamp(),old.updated_at+interval '1 microsecond'); end if;
  return new;
end $$;
create trigger alias_review_bump_revision before update on public.lineup_unresolved_player_names
  for each row execute function public.alias_review_bump_queue_revision();

create index if not exists alias_review_players_surname on public.players("lastName",id);
create index if not exists alias_review_rosters_season_player on public.rosters("seasonId","playerId");
create index if not exists alias_review_verified_season_player on public.tweet_player_memberships(season_id,player_id);

do $$ declare fn record; begin
  for fn in select oid::regprocedure sig,proname from pg_proc
    where pronamespace='public'::regnamespace and starts_with(proname,'alias_review_') loop
    execute format('revoke all on function %s from public,anon,authenticated',fn.sig);
    if fn.proname not in ('alias_review_queue_trigger','alias_review_fence_writer','alias_review_rule_writer','alias_review_bump_queue_revision','alias_review_source_clock_change') then
      execute format('grant execute on function %s to service_role',fn.sig);
    end if;
  end loop;
end $$;
commit;
