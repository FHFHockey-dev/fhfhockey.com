begin;
set local lock_timeout = '5s';

create index if not exists alias_review_snapshots_archive_cursor on public.line_source_snapshots(snapshot_date,capture_key);
create index if not exists alias_review_ccc_archive_cursor on public.lines_ccc(snapshot_date,capture_key);
create index if not exists alias_review_rule_versions_player on public.player_alias_rule_versions(player_id);
create index if not exists alias_review_aliases_player on public.lineup_player_name_aliases(player_id);
create index if not exists alias_review_queue_resolved_player on public.lineup_unresolved_player_names(resolved_player_id) where resolved_player_id is not null;
create index if not exists alias_review_queue_archive_capture on public.lineup_unresolved_player_names((metadata->>'captureKey')) where metadata ? 'captureKey';
create index if not exists alias_review_queue_archive_original on public.player_alias_review_queue_history(original_id,queue_id,seq);
create index if not exists alias_review_projection_players on public.tweet_projection_reports
 using gin(jsonb_path_query_array(payload,'$.interpretation.**.playerId') jsonb_path_ops);
create index if not exists alias_review_snapshot_players on public.line_claim_revisions
 using gin(jsonb_path_query_array(payload,'$.unit.players[*].playerId') jsonb_path_ops);

create table public.player_alias_archive_partitions (
  partition text primary key,
  family text not null check(family in ('general','ccc')),
  first_date date not null,
  last_date date not null check(last_date>=first_date),
  watermark timestamptz not null,
  cursor_date date,
  cursor_capture text,
  normalization int not null default 1,
  expected integer not null,
  checked integer not null default 0,
  base_done boolean not null default false,
  state text not null default 'building' check(state in ('building','covered','incomplete')),
  reason text
);
create index player_alias_archive_partition_family on public.player_alias_archive_partitions(family,first_date,last_date);

create table public.player_alias_archive_captures (
  id uuid primary key default gen_random_uuid(),
  family text not null,
  capture_key text not null,
  partition text not null references public.player_alias_archive_partitions(partition),
  source text not null,
  snapshot_date date not null,
  source_revision timestamptz not null,
  original_id text,
  carrier_id text,
  author text,
  role text not null check(role in ('primary','quote')),
  published_at timestamptz,
  observed_at timestamptz,
  body text,
  revision text,
  unavailable_reason text,
  excluded_reason text,
  unique(family,capture_key)
);
create index player_alias_archive_revision on public.player_alias_archive_captures(revision);
create index player_alias_archive_original on public.player_alias_archive_captures(original_id);
create index player_alias_archive_carrier on public.player_alias_archive_captures(carrier_id);
create index player_alias_archive_capture_key on public.player_alias_archive_captures(capture_key);
create index player_alias_archive_missing on public.player_alias_archive_captures(partition) where unavailable_reason is not null;

create table public.player_alias_archive_tokens (
  capture_id uuid not null references public.player_alias_archive_captures(id) on delete cascade,
  ordinal integer not null,
  token text not null,
  primary key(capture_id,ordinal)
);
create index player_alias_archive_token_lookup on public.player_alias_archive_tokens(token,capture_id);
create table public.player_alias_archive_players (
  player_id bigint not null,
  capture_id uuid not null references public.player_alias_archive_captures(id) on delete cascade,
  primary key(player_id,capture_id)
);
create index player_alias_archive_reverse_delete on public.player_alias_archive_players(capture_id);
create table public.player_alias_archive_pending (
  partition text not null references public.player_alias_archive_partitions(partition),
  capture_key text not null,
  primary key(partition,capture_key)
);

insert into public.player_alias_review_dependencies values
 ('player_alias_archive_partitions','{partition}'),('player_alias_archive_captures','{id,revision,capture_key}'),
 ('player_alias_review_targets','{queue_id}'),('player_alias_review_queue_history','{original_id,queue_id}') on conflict do nothing;
create trigger alias_review_guard_write before insert or update or delete on public.player_alias_archive_partitions
 for each row execute function public.alias_review_fence_writer();
create trigger alias_review_guard_write before insert or update or delete on public.player_alias_archive_captures
 for each row execute function public.alias_review_fence_writer();
create trigger alias_review_archive_queue_guard before insert or update or delete on public.player_alias_review_queue_history
 for each row execute function public.alias_review_fence_writer();
do $$ begin
  if not exists(select 1 from pg_trigger where tgrelid='public.player_alias_review_targets'::regclass and tgname='alias_review_guard_write') then
    create trigger alias_review_guard_write before insert or update or delete on public.player_alias_review_targets
      for each row execute function public.alias_review_fence_writer();
  end if;
end $$;

create function public.alias_review_archive_tokens(p_text text) returns table(ordinal bigint, token text)
language sql immutable security invoker set search_path='' as $$
  select word.ordinal,lower(word.value collate "default")
  from regexp_split_to_table(normalize(coalesce(p_text,''), NFC),'[^[:alnum:]''’]+') with ordinality word(value,ordinal)
  where word.value<>''
$$;

create function public.alias_review_archive_mark_dirty() returns trigger
language plpgsql security definer set search_path='' as $$
declare f text:=tg_argv[0]; input record;
begin
  if tg_op='UPDATE' and new is not distinct from old then return new; end if;
  perform pg_advisory_xact_lock_shared(hashtextextended('alias-archive:'||f,0));
  -- Follow both dates if a source revision was reclassified into a different range.
  for input in select distinct p.partition,touched.capture from public.player_alias_archive_partitions p
    cross join (values(case when tg_op<>'INSERT' then old.capture_key end,case when tg_op<>'INSERT' then old.snapshot_date end),
                    (case when tg_op<>'DELETE' then new.capture_key end,case when tg_op<>'DELETE' then new.snapshot_date end)) touched(capture,day)
    where p.family=f and touched.day between p.first_date and p.last_date
    order by p.partition,touched.capture
  loop
    insert into public.player_alias_archive_pending values(input.partition,input.capture) on conflict do nothing;
    update public.player_alias_archive_partitions set state='incomplete',reason='Retained source revisions need an incremental refresh.'
      where partition=input.partition and base_done;
  end loop;
  return null;
end $$;
create trigger alias_review_archive_dirty after insert or update or delete on public.line_source_snapshots
 for each row execute function public.alias_review_archive_mark_dirty('general');
create trigger alias_review_archive_dirty after insert or update or delete on public.lines_ccc
 for each row execute function public.alias_review_archive_mark_dirty('ccc');

create function public.alias_review_archive_record(p_partition text,p_family text,p_row jsonb) returns void
language plpgsql security invoker set search_path='' as $$
declare capture uuid; o_id text; c_id text; credited text; b text; pub timestamptz; r text;
  problem text; exclusion text; native jsonb; quote boolean:=p_row->>'primary_text_source'='quoted_oembed';
  byline_url text; printed text; fx jsonb; original_clock text;
begin
  c_id:=p_row->>'tweet_id';
  o_id:=case when quote then p_row->>'quoted_tweet_id' else coalesce(p_row#>>'{metadata,sourceProvenance,originalTweetId}',c_id) end;
  byline_url:=case when quote then p_row->>'quoted_tweet_url'
    else coalesce(p_row#>>'{metadata,providerPostUrl}',p_row->>'tweet_url',p_row->>'source_url') end;
  credited:=case when quote then p_row->>'quoted_author_handle'
    else coalesce(p_row#>>'{metadata,sourceProvenance,originalAuthor}',p_row->>'source_handle') end;
  if p_row#>>'{raw_payload,data,id}'=o_id then native:=p_row#>'{raw_payload,data}';
  else select t into native from jsonb_array_elements(coalesce(p_row#>'{raw_payload,includes,tweets}','[]')) t where t->>'id'=o_id limit 1;
  end if;
  fx:=case when quote then p_row#>'{raw_payload,fx,quote}' else p_row#>'{raw_payload,fx}' end;
  printed:=case when quote then p_row->>'quoted_raw_text' else p_row->>'raw_text' end;
  b:=coalesce(native->>'text',case when fx->>'id'=o_id then fx#>>'{raw_text,text}' end,
    case when quote or c_id=o_id then printed end);
  original_clock:=coalesce(case when quote then p_row#>>'{metadata,quotedPostedAt}' end,native->>'created_at',p_row->>'tweet_posted_at');
  begin pub:=original_clock::timestamptz; exception when datetime_field_overflow or invalid_datetime_format then pub:=null; end;
  if b is null or btrim(b)='' or o_id is null or pub is null or credited is null or p_row->>'primary_text_source' is null
    or (quote and (c_id is null or c_id=o_id))
    or (native is null and (byline_url is null or right(rtrim(byline_url,'/'),length(o_id)+1)<>'/'||o_id))
    or credited!~'^@?[A-Za-z0-9_]{1,15}$' or o_id!~'^[0-9]{15,20}$'
    or (not quote and native is null and fx is null and printed ~* '^\s*RT\s+@') then
    problem:='The retained credited original, body or publication clock is unavailable.';
  end if;
  credited:=ltrim(lower(credited),'@');
  if problem is null and floor((floor(o_id::numeric / 4194304) + 1288834974657) / 1000) <> floor(extract(epoch from pub)) then
    problem:='The retained original clock conflicts with the original status.';
  end if;
  if p_row->>'nhl_filter_status'='rejected_non_nhl' then exclusion:='The retained source is non-NHL.'; end if;
  if p_row#>>'{metadata,claimPublicationMode}'='shadow' then exclusion:='The retained claim is shadow-only.'; end if;
  if problem is null then r:=encode(sha256(convert_to(jsonb_build_array(o_id,pub,lower(credited),b)::text,'UTF8')),'hex'); end if;
  insert into public.player_alias_archive_captures(family,capture_key,partition,source,snapshot_date,source_revision,
     original_id,carrier_id,author,role,published_at,observed_at,body,revision,unavailable_reason,excluded_reason)
  values(p_family,p_row->>'capture_key',p_partition,p_row->>'source',(p_row->>'snapshot_date')::date,(p_row->>'updated_at')::timestamptz,
     o_id,case when c_id<>o_id then c_id end,lower(credited),case when quote then 'quote' else 'primary' end,pub,
     (p_row->>'observed_at')::timestamptz,b,r,problem,exclusion)
  on conflict(family,capture_key) do update set partition=excluded.partition,source=excluded.source,snapshot_date=excluded.snapshot_date,
    source_revision=excluded.source_revision,original_id=excluded.original_id,carrier_id=excluded.carrier_id,author=excluded.author,
    role=excluded.role,published_at=excluded.published_at,observed_at=excluded.observed_at,body=excluded.body,
    revision=excluded.revision,unavailable_reason=excluded.unavailable_reason,excluded_reason=excluded.excluded_reason
  returning id into capture;
  delete from public.player_alias_archive_tokens where capture_id=capture;
  if problem is null then
    insert into public.player_alias_archive_tokens select capture,t.ordinal,t.token from public.alias_review_archive_tokens(b) t;
  end if;
  delete from public.player_alias_archive_players where capture_id=capture;
  insert into public.player_alias_archive_players
    select distinct p.value::bigint,capture
    from unnest(array['matched_player_ids','line_1_player_ids','line_2_player_ids','line_3_player_ids','line_4_player_ids',
      'pair_1_player_ids','pair_2_player_ids','pair_3_player_ids','scratches_player_ids','injured_player_ids']) k(field)
    cross join lateral jsonb_array_elements_text(case when jsonb_typeof(p_row->k.field)='array' then p_row->k.field else '[]'::jsonb end) p(value)
    where p.value~'^\d+$'
  union select (p_row->>slot)::bigint,capture from unnest(array['goalie_1_player_id','goalie_2_player_id']) slot
    where (p_row->>slot)~'^\d+$';
end $$;

create function public.alias_review_archive_fill(p_family text,p_first date,p_last date,p_limit int default 50) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare p public.player_alias_archive_partitions%rowtype; source_table regclass; src jsonb; entry record;
  check_count integer; total integer; processed integer:=0; pending_count integer; missing boolean; next_state text;
  name text:=concat(p_family,':',p_first,'/',p_last); frontier timestamptz:=clock_timestamp();
begin
  source_table:=case p_family when 'general' then 'public.line_source_snapshots'::regclass
    when 'ccc' then 'public.lines_ccc'::regclass end;
  if source_table is null or p_first is null or p_last is null or p_last<p_first or p_last-p_first>366 or p_limit not between 1 and 100 then
    raise exception using errcode='22023',message='Choose one bounded source/date range and batch size.';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('alias-archive:'||p_family,0));
  select * into p from public.player_alias_archive_partitions where partition=name for update;
  if not found then
    if exists(select 1 from public.player_alias_archive_partitions existing where existing.family=p_family
      and p_first<=existing.last_date and existing.first_date<=p_last) then
      raise exception using errcode='22023',message='Use the existing source/date range and resume its cursor.';
    end if;
    execute format('select count(*) from %s where snapshot_date between $1 and $2 and updated_at <= $3',source_table) into total
      using p_first,p_last,frontier;
    insert into public.player_alias_archive_partitions(partition,family,first_date,last_date,watermark,expected)
      values(name,p_family,p_first,p_last,frontier,total) returning * into p;
  end if;
  if not p.base_done then
    for src in execute format('select to_jsonb(s) from %s s where snapshot_date between $1 and $2 and updated_at <= $3
      and (snapshot_date,capture_key)>($4,$5) order by snapshot_date,capture_key limit $6',source_table)
      using p_first,p_last,p.watermark,coalesce(p.cursor_date,p_first),coalesce(p.cursor_capture,''),p_limit
    loop
      perform public.alias_review_archive_record(name,p_family,src);
      p.cursor_date:=(src->>'snapshot_date')::date; p.cursor_capture:=src->>'capture_key'; processed:=processed+1;
    end loop;
    p.base_done:=processed<p_limit;
  end if;
  if p.base_done and processed<p_limit then
    for entry in select capture_key from public.player_alias_archive_pending where partition=name order by capture_key limit (p_limit-processed)
    loop
      execute format('select to_jsonb(s) from %s s where capture_key=$1 and snapshot_date between $2 and $3',source_table) into src
        using entry.capture_key,p_first,p_last;
      if src is null then
        delete from public.player_alias_archive_captures c where c.partition=name and c.capture_key=entry.capture_key;
      else perform public.alias_review_archive_record(name,p_family,src);
      end if;
      delete from public.player_alias_archive_pending d where d.partition=name and d.capture_key=entry.capture_key;
      processed:=processed+1;
    end loop;
  end if;
  select count(*),coalesce(bool_or(unavailable_reason is not null),false) into check_count,missing
    from public.player_alias_archive_captures c where c.partition=name;
  select count(*) into pending_count from public.player_alias_archive_pending where partition=name;
  if p.base_done and pending_count=0 then
    execute format('select count(*) from %s where snapshot_date between $1 and $2',source_table) into p.expected using p_first,p_last;
  end if;
  next_state:=case when not p.base_done then 'building'
    when pending_count>0 or missing or p.expected<>check_count then 'incomplete' else 'covered' end;
  update public.player_alias_archive_partitions set checked=check_count,expected=p.expected,base_done=p.base_done,
    cursor_date=p.cursor_date,cursor_capture=p.cursor_capture,watermark=case when next_state='covered' then frontier else p.watermark end,
    state=next_state,reason=case when next_state='covered' then null when pending_count>0 then 'Retained source revisions need an incremental refresh.'
      when missing then 'One or more credited originals are unavailable.' else 'The retained source range has not been fully enumerated.' end
    where partition=name returning * into p;
  return jsonb_build_object('partition',to_jsonb(p),'batchChecked',processed,'incrementalPending',pending_count);
end $$;

create function public.alias_review_archive_pattern(p_spelling text) returns text
language sql immutable security invoker set search_path='' as $$
  select '(?<![[:alnum:]])'||coalesce(string_agg(
    case when c.value in ('.','^','$','*','+','?','(',')','[',']','{','}','|',chr(92)) then chr(92)||c.value
      when c.value=' ' then '[[:blank:]]+' else c.value end,'' order by c.ordinal),'')||'(?![[:alnum:]])'
  from regexp_split_to_table(regexp_replace(btrim(p_spelling),'[[:space:]]+',' ','g'),'') with ordinality c(value,ordinal)
$$;

create function public.alias_review_archive_discover(
  p_spelling text,p_player bigint,p_offset int default 0,p_limit int default 50,p_queue uuid default null,p_decision uuid default null,
  p_revision text default null
) returns jsonb language sql stable security invoker set search_path='' set timezone='UTC' as $$
with spellings as materialized (
  select btrim(p_spelling) spelling where length(btrim(p_spelling)) between 1 and 100
  union select q.raw_name from public.lineup_unresolved_player_names q
    where q.id=p_queue and lower(btrim(q.normalized_name))=lower(btrim(p_spelling)) and length(q.raw_name) between 1 and 100
  union select coalesce(rule->>'alias',normalized_alias) from public.player_alias_rule_versions
    where decision_id in (p_decision,(select supersedes from public.player_alias_review_decisions where id=p_decision)) and player_id=p_player
), wanted as (
  select spelling,array(select t.token from public.alias_review_archive_tokens(spelling) t order by t.ordinal) tokens from spellings
), token_candidates as (
  select distinct t.capture_id,w.spelling
  from wanted w join public.player_alias_archive_tokens t on t.token=w.tokens[1]
  where not exists(select 1 from generate_subscripts(w.tokens,1) pos
    where pos>1 and not exists(select 1 from public.player_alias_archive_tokens next
      where next.capture_id=t.capture_id and next.ordinal=t.ordinal+pos-1 and next.token=w.tokens[pos]))
), exact as (
  select c.id,array_agg(distinct t.spelling order by t.spelling) spellings
  from token_candidates t join public.player_alias_archive_captures c on c.id=t.capture_id
  where c.body ~* public.alias_review_archive_pattern(t.spelling)
  group by c.id
), queue_links as materialized (
  select q.id,q.tweet_id,q.metadata->>'captureKey' capture_key,q.metadata->>'primaryTweetId' original_id,
    q.status,q.metadata,q.raw_name,q.context_text
  from public.lineup_unresolved_player_names q where q.id=p_queue
    or q.normalized_name in (select lower(spelling) from spellings)
    or q.resolved_player_id=p_player or (p_decision is not null and exists(
      select 1 from public.player_alias_review_targets t where t.decision_id=p_decision and t.queue_id=q.id))
), linked as (
  select capture_id id from public.player_alias_archive_players where player_id=p_player
  union select c.id from public.news_feed_item_players np join public.news_feed_items n on n.id=np.news_item_id
    join public.player_alias_archive_captures c on c.original_id=coalesce(n.original_tweet_id,n.source_tweet_id)
    where np.player_id=p_player
  union select c.id from public.tweet_player_events e join public.player_alias_archive_captures c
    on c.original_id=coalesce(e.payload#>>'{provenance,originalTweetId}',e.payload->>'originalTweetId',e.payload->>'tweetId')
    where e.player_id=p_player
  union select c.id from public.tweet_player_events e join public.tweet_projection_reports r
    on r.report_key=regexp_replace(e.event_key,':[0-9]+:[0-9]+(:[^:]+)?$','')
    join public.player_alias_archive_captures c on c.original_id=r.payload#>>'{provenance,originalTweetId}' where e.player_id=p_player
  union select c.id from public.tweet_projection_reports r join public.player_alias_archive_captures c
    on c.original_id=r.payload#>>'{provenance,originalTweetId}'
    where jsonb_path_query_array(r.payload,'$.interpretation.**.playerId') @> jsonb_build_array(p_player)
  union select c.id from public.line_claim_revisions r join public.line_source_captures s on s.capture_id=r.capture_id
    join public.player_alias_archive_captures c on c.original_id=coalesce(r.payload#>>'{provenance,originalTweetId}',
      substring(s.original_identity,'([0-9]{15,20})/?$'))
    where jsonb_path_query_array(r.payload,'$.unit.players[*].playerId') @> jsonb_build_array(p_player)
), related as (
  select c.id,q.id as queue_id,q.status,q.metadata,q.raw_name,q.context_text
  from queue_links q join public.player_alias_archive_captures c on c.capture_key=q.capture_key
  union all select c.id,q.id,q.status,q.metadata,q.raw_name,q.context_text from queue_links q join public.player_alias_archive_captures c on c.original_id=coalesce(q.original_id,q.tweet_id)
  union all select c.id,q.id,q.status,q.metadata,q.raw_name,q.context_text from queue_links q join public.player_alias_archive_captures c on c.carrier_id=q.tweet_id
), candidates as (
  select id from exact union select id from linked union select id from related
), chosen as (
  select distinct on (c.revision) c.id,c.revision,c.published_at,c.source_revision,c.excluded_reason
  from candidates a join public.player_alias_archive_captures c on c.id=a.id
    join public.player_alias_archive_partitions p on p.partition=c.partition and p.state='covered' and p.normalization=1
  where c.revision is not null
  order by c.revision,(c.excluded_reason is not null),c.capture_key
), peers as materialized (
  select c.id,c.revision,c.capture_key,c.original_id,c.carrier_id from chosen a
  join public.player_alias_archive_captures c on c.revision=a.revision
  join public.player_alias_archive_partitions p on p.partition=c.partition and p.state='covered' and p.normalization=1
), pending_links as (
  select c.revision,r.queue_id from related r join peers c on c.id=r.id
  union select c.revision,q.id from peers c join public.lineup_unresolved_player_names q on q.tweet_id in (c.original_id,c.carrier_id)
  union select c.revision,q.id from peers c join public.lineup_unresolved_player_names q
    on q.metadata ? 'captureKey' and q.metadata->>'captureKey'=c.capture_key
  union select c.revision,h.queue_id from peers c join public.player_alias_review_queue_history h on h.original_id in (c.original_id,c.carrier_id)
), pending as materialized (
  select l.revision,l.queue_id,q.raw_name,q.metadata,q.context_text from pending_links l
  join public.lineup_unresolved_player_names q on q.id=l.queue_id
  left join lateral (select open from public.player_alias_review_queue_history where queue_id=l.queue_id order by seq desc limit 1) latest on true
  where q.status='pending' or latest.open or exists(select 1 from public.player_alias_review_targets target where target.queue_id=l.queue_id
    and target.state in ('queued','running','awaiting','deferred','conflict','exhausted'))
), page as (
  select * from chosen order by published_at desc,revision offset greatest(p_offset,0) limit least(greatest(p_limit,1),100)
), displayed as (
  select c.*,coalesce(e.spellings,'{}') spellings,array(select distinct p.capture_key
     from peers p where p.revision=c.revision order by p.capture_key) captures,
    coalesce((select jsonb_agg(to_jsonb(q)-'revision'-'queue_id' order by q.queue_id) from pending q where q.revision=c.revision),'[]') pending_spans,
    exists(select 1 from peers pc join linked l on l.id=pc.id where pc.revision=c.revision) linked,
    (select "fullName" from public.players where id=p_player) canonical
  from page a join public.player_alias_archive_captures c on c.id=a.id left join exact e on e.id=c.id
), partition_info as (
  select p.partition,p.watermark,p.first_date,p.last_date,p.cursor_date,p.cursor_capture,p.expected,p.normalization,
    case when p.state='covered' then checked end checked,
    case when p.state='covered' then (select count(distinct c.revision) from exact t join public.player_alias_archive_captures c on c.id=t.id
      where c.partition=p.partition) end matched,
    case when p.state<>'covered' or p.normalization<>1 then coalesce(p.reason,'This retained range is unavailable.') end reason
  from public.player_alias_archive_partitions p
  union all select f.family||':unconfigured',null,null,null,null,null,null,null,null,null,'No bounded retained date range has been indexed for this source.'
    from (values('general'),('ccc')) f(family)
    where not exists(select 1 from public.player_alias_archive_partitions p where p.family=f.family)
), frontier as (
  select encode(sha256(convert_to(jsonb_build_array('archive-discovery-v1',p_spelling,p_player,p_queue,p_decision,
    (select jsonb_agg(to_jsonb(p) order by partition) from partition_info p),
    (select jsonb_agg(to_jsonb(c) order by published_at desc,revision) from chosen c),
    (select jsonb_agg(to_jsonb(p) order by p.revision,p.capture_key,p.id) from peers p),
    (select jsonb_agg(to_jsonb(e) order by e.id) from exact e join chosen c on c.id=e.id),
    (select jsonb_agg(l.id order by l.id) from linked l join peers p on p.id=l.id),
    (select jsonb_agg(to_jsonb(q) order by q.revision,q.queue_id) from pending q),
    (select "fullName" from public.players where id=p_player))::text,'UTF8')),'hex') revision
), checked as (
  select revision,(p_revision is distinct from revision and (p_revision is not null or p_offset>0)) stale from frontier
)
select jsonb_build_object('revision',checked.revision,'stale',checked.stale,
  'rows',case when checked.stale then '[]'::jsonb else coalesce((select jsonb_agg(to_jsonb(d) order by published_at desc,revision) from displayed d),'[]') end,
  'nextOffset',case when not checked.stale and greatest(p_offset,0)+least(greatest(p_limit,1),100)<(select count(*) from chosen)
    then greatest(p_offset,0)+least(greatest(p_limit,1),100) end,
  'coverage',jsonb_build_object('complete',not exists(select 1 from partition_info where reason is not null),
    'partitions',(select jsonb_agg(to_jsonb(p) order by partition) from partition_info p))) from checked
$$;

do $$ declare t text; f regprocedure; begin
  foreach t in array array['player_alias_archive_partitions','player_alias_archive_captures','player_alias_archive_tokens',
    'player_alias_archive_players','player_alias_archive_pending'] loop
    execute format('alter table public.%I enable row level security',t);
    execute format('revoke all on public.%I from public,anon,authenticated,service_role',t);
    execute format('grant select,insert,update,delete on public.%I to service_role',t);
  end loop;
  foreach f in array array['public.alias_review_archive_tokens(text)'::regprocedure,'public.alias_review_archive_record(text,text,jsonb)'::regprocedure,
    'public.alias_review_archive_fill(text,date,date,int)'::regprocedure,'public.alias_review_archive_pattern(text)'::regprocedure,
    'public.alias_review_archive_discover(text,bigint,int,int,uuid,uuid,text)'::regprocedure,'public.alias_review_archive_mark_dirty()'::regprocedure] loop
    execute format('revoke all on function %s from public,anon,authenticated',f);
    execute format('grant execute on function %s to service_role',f);
  end loop;
end $$;
commit;
