begin;

-- Only writes performed by the ordinary writer below create ownership. Existing rows start unowned.
create table public.news_automation_ownership (
  card_id uuid primary key references public.news_feed_items(id) on delete cascade,
  review_id uuid not null references public.tweet_pattern_review_items(id) on delete cascade,
  assignments_sha bytea not null check (octet_length(assignments_sha) = 32)
);
alter table public.news_automation_ownership enable row level security;
revoke all on public.news_automation_ownership from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.news_automation_ownership to service_role;

-- A machine-written suggestion belongs to its review even after the public card is promoted from
-- a draft on a different review. Its digest covers both assignment and highlight arrays.
create table public.news_automation_suggestions (
  review_id uuid primary key references public.tweet_pattern_review_items(id) on delete cascade,
  assignments_sha bytea not null check(octet_length(assignments_sha)=32)
);
alter table public.news_automation_suggestions enable row level security;
revoke all on public.news_automation_suggestions from public,anon,authenticated,service_role;
grant select,insert,update on public.news_automation_suggestions to service_role;

-- Even a same-value manual save takes ownership. This also covers the older unlinked by-ID editor.
create function public.invalidate_ordinary_news_ownership_v1() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_relid='public.news_feed_items'::regclass and tg_op='UPDATE' then
    delete from public.news_automation_ownership where card_id = old.id;
  elsif tg_relid='public.news_feed_item_players'::regclass and tg_op in ('INSERT','UPDATE','DELETE') then
    if tg_op in ('UPDATE','DELETE') then
      delete from public.news_automation_ownership where card_id = old.news_item_id;
    end if;
    if tg_op in ('INSERT','UPDATE') then
      delete from public.news_automation_ownership where card_id = new.news_item_id;
    end if;
  else
    raise exception 'Unexpected News ownership trigger target' using errcode='22023';
  end if;
  return null;
end;
$$;
revoke all on function public.invalidate_ordinary_news_ownership_v1() from public, anon, authenticated, service_role;
create trigger invalidate_ordinary_news_card_ownership after update on public.news_feed_items
for each row execute function public.invalidate_ordinary_news_ownership_v1();
create trigger invalidate_ordinary_news_player_ownership after insert or update or delete on public.news_feed_item_players
for each row execute function public.invalidate_ordinary_news_ownership_v1();

create function public.news_automatic_highlights_v1(assignments jsonb) returns jsonb
language plpgsql immutable security invoker set search_path='' as $$
declare highlights jsonb;
begin
  if jsonb_typeof(assignments) is distinct from 'array'
    or exists(select from jsonb_array_elements(assignments) a where jsonb_typeof(a->'highlightPhrases') is distinct from 'array') then
    raise exception 'Invalid automatic review assignments' using errcode='22023'; end if;
  if exists(select from jsonb_array_elements(assignments) a cross join lateral jsonb_array_elements(a->'highlightPhrases') v
      where jsonb_typeof(v) is distinct from 'string') then
    raise exception 'Invalid automatic highlight phrase' using errcode='22023'; end if;
  select coalesce(jsonb_agg(v.value order by a.num,v.num),'[]') into highlights
    from jsonb_array_elements(assignments) with ordinality a(value,num)
    cross join lateral jsonb_array_elements(a.value->'highlightPhrases') with ordinality v(value,num);
  return highlights;
end;
$$;
revoke all on function public.news_automatic_highlights_v1(jsonb) from public,anon,authenticated;
grant execute on function public.news_automatic_highlights_v1(jsonb) to service_role;

create function public.same_ordinary_news_source_v1(a public.tweet_pattern_review_items,b public.tweet_pattern_review_items,origin_id text)
returns boolean language sql immutable security invoker set search_path='' as $$
  with texts as (select case when a.tweet_id=origin_id then a.review_text when a.quoted_tweet_id=origin_id then a.quoted_text end as a_text,
    case when b.tweet_id=origin_id then b.review_text when b.quoted_tweet_id=origin_id then b.quoted_text end as b_text)
  select coalesce(nullif(btrim(regexp_replace(a_text,'^RT @[A-Za-z0-9_]{1,15}:[[:space:]]*','','i')),'')
           = nullif(btrim(regexp_replace(b_text,'^RT @[A-Za-z0-9_]{1,15}:[[:space:]]*','','i')),'')
           and a.team_id is not distinct from b.team_id,false) from texts;
$$;
revoke all on function public.same_ordinary_news_source_v1(public.tweet_pattern_review_items,public.tweet_pattern_review_items,text) from public,anon,authenticated;
grant execute on function public.same_ordinary_news_source_v1(public.tweet_pattern_review_items,public.tweet_pattern_review_items,text) to service_role;

create function public.lock_news_source_keys_v1(p_ids text[]) returns void
language plpgsql security invoker set search_path = '' as $$
declare k bigint;
begin
  for k in select distinct hashtextextended('fhfh:news-source:'||v,0) as key from unnest(p_ids) x(v)
    where v is not null order by key loop perform pg_advisory_xact_lock(k); end loop;
end;
$$;
revoke all on function public.lock_news_source_keys_v1(text[]) from public,anon,authenticated;
grant execute on function public.lock_news_source_keys_v1(text[]) to service_role;

create function public.write_automatic_linked_news_v1(
  p_expected_review jsonb, p_expected_existing jsonb, p_card jsonb, p_players jsonb, p_review_assignments jsonb
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  req public.news_feed_items%rowtype;
  current_card public.news_feed_items%rowtype;
  review public.tweet_pattern_review_items%rowtype;
  prior_review public.tweet_pattern_review_items%rowtype;
  receipt public.news_automation_ownership%rowtype;
  expected_id uuid := (p_expected_existing->>'id')::uuid;
  family uuid[]; related_cards uuid[]; target uuid; changed boolean; players_changed boolean;
  previous_players jsonb; incoming_players jsonb; highlights jsonb; expected_sha bytea;
  stamp timestamptz; result_action text; attached integer := 0;
  no_review constant jsonb := '{"itemId":null,"action":"protected_review","assignmentsSynced":0}'::jsonb;
  no_holder constant jsonb := '{"action":"protected_existing","assignmentsSynced":0}'::jsonb;
begin
  if jsonb_typeof(p_card) is distinct from 'object' or jsonb_typeof(p_players) is distinct from 'array'
    or jsonb_typeof(p_review_assignments) is distinct from 'array' then
    raise exception 'Malformed automatic News write' using errcode='22023';
  end if;
  select * into req from jsonb_populate_record(null::public.news_feed_items,p_card);
  if req.source_review_item_id is null or req.card_status not in ('published','draft') or req.card_status is null
    or req.category is null or (req.card_status='published' and req.category='GOALIE START' and req.subcategory='CONFIRMED STARTER')
    or coalesce(req.metadata#>>'{automation,source}','') not in ('tweet_news_phrase_dictionary','tweet_news_model_inference')
    or nullif(btrim(req.headline),'') is null then return no_review; end if;
  if jsonb_typeof(p_expected_review) is distinct from 'object' or not (p_expected_review ?& array[
     'id','updated_at','review_status','reviewed_at','reviewed_category','reviewed_subcategory','notes','review_assignments',
     'selected_highlights','metadata','source_row_key','source_created_at','team_id','team_abbreviation','review_text','raw_text','enriched_text','quoted_text'
  ]) then return no_review; end if;

  -- Source and holder review locks precede card locks. A manual linked save takes the same family locks.
  select * into prior_review from public.tweet_pattern_review_items where id=req.source_review_item_id;
  perform public.lock_news_source_keys_v1(array[prior_review.tweet_id,prior_review.quoted_tweet_id,req.original_tweet_id]);
  select array_agg(id order by id) into family from public.tweet_pattern_review_items
   where id=req.source_review_item_id or id=(p_expected_existing->>'source_review_item_id')::uuid
      or (req.original_tweet_id is not null and (tweet_id=req.original_tweet_id or quoted_tweet_id=req.original_tweet_id));
  perform 1 from public.tweet_pattern_review_items where id=any(family) order by id for update;
  select * into review from public.tweet_pattern_review_items where id=req.source_review_item_id;
  if not found or (review.tweet_id,review.quoted_tweet_id) is distinct from (prior_review.tweet_id,prior_review.quoted_tweet_id)
    or (review.metadata->>'goalieNewsReviewCustody') is distinct from 'source_only'
    or review.review_status is distinct from 'pending' or review.reviewed_at is not null or review.reviewed_category is not null
    or review.reviewed_subcategory is not null or review.notes is not null or review.metadata->>'answerKey' is not null
    or review.id is distinct from (p_expected_review->>'id')::uuid or review.tweet_id is distinct from req.source_tweet_id
    or review.updated_at is distinct from (p_expected_review->>'updated_at')::timestamptz
    or review.source_created_at is distinct from (p_expected_review->>'source_created_at')::timestamptz
    or exists (select from jsonb_each(p_expected_review - array['updated_at','source_created_at','created_at','reviewed_at']) e
               where e.value is distinct from to_jsonb(review)->e.key)
    or p_expected_review->>'reviewed_at' is not null then return no_review; end if;
  if req.original_tweet_id is not null and (req.original_tweet_id !~ '^[0-9]+$' or req.source_url is null
    or req.source_url !~ ('^https://x\.com/[A-Za-z0-9_]{1,15}/status/' || req.original_tweet_id || '$')
    or (req.original_tweet_id is distinct from review.tweet_id and req.original_tweet_id is distinct from review.quoted_tweet_id)) then
    return no_review;
  end if;

  if exists(select from public.tweet_pattern_review_items s where s.id=any(family) and s.id<>review.id
    and (s.review_status is distinct from 'pending' or s.metadata->>'goalieNewsReviewCustody'='protected_decision'
       or s.reviewed_at is not null or s.reviewed_category is not null or s.reviewed_subcategory is not null
       or s.notes is not null or s.metadata->>'answerKey' is not null
       or (s.metadata->>'goalieNewsReviewCustody') is distinct from 'source_only'
       or ((s.review_assignments is distinct from '[]'::jsonb or s.selected_highlights is distinct from '[]'::jsonb)
         and not exists(select from public.news_automation_suggestions owned
           where owned.review_id=s.id
             and owned.assignments_sha=sha256(convert_to(jsonb_build_array(s.review_assignments,s.selected_highlights)::text,'UTF8')))))) then
    return no_review; end if;
  perform 1 from public.news_feed_items where source_review_item_id=any(family)
    or original_tweet_id=req.original_tweet_id or id=expected_id order by id for update;
  select array_agg(id order by id) into related_cards from public.news_feed_items where source_review_item_id=any(family)
    or original_tweet_id=req.original_tweet_id or id=expected_id;
  if coalesce(cardinality(related_cards),0)>1 then return no_holder||jsonb_build_object('itemId',null); end if;
  target:=related_cards[1];
  if target is distinct from expected_id then
    if target is not null and exists(select from public.news_feed_items h where h.id=target
       and h.source_review_item_id is distinct from review.id and h.original_tweet_id=req.original_tweet_id) then
      return jsonb_build_object('action','duplicate_original','itemId',target,'assignmentsSynced',0);
    end if;
    return no_holder||jsonb_build_object('itemId',target);
  end if;
  expected_sha:=sha256(convert_to(jsonb_build_array(review.review_assignments,review.selected_highlights)::text,'UTF8'));
  if target is null then
    if nullif(p_expected_existing,'null'::jsonb) is not null or review.review_assignments is distinct from '[]'::jsonb
      or review.selected_highlights is distinct from '[]'::jsonb then return no_review; end if;
  else
    select * into current_card from public.news_feed_items where id=target;
    select * into receipt from public.news_automation_ownership where card_id=target for update;
    if not found or receipt.review_id is distinct from current_card.source_review_item_id
      or current_card.card_status='archived' or (current_card.category='GOALIE START' and current_card.subcategory='CONFIRMED STARTER')
      or (current_card.metadata->>'ordinaryNewsWriteProtocol') is distinct from 'automatic_linked_v1'
      or not (p_expected_existing ?& array['id','source_review_item_id','updated_at','metadata','card_status','original_tweet_id','published_at','category','subcategory'])
      or current_card.updated_at is distinct from (p_expected_existing->>'updated_at')::timestamptz
      or current_card.published_at is distinct from (p_expected_existing->>'published_at')::timestamptz
      or exists(select from jsonb_each(p_expected_existing - array['updated_at','published_at']) e
                where e.value is distinct from to_jsonb(current_card)->e.key)
      or (current_card.card_status='published' and req.card_status<>'published')
      or (current_card.original_tweet_id is not null and current_card.original_tweet_id is distinct from req.original_tweet_id)
      then return no_holder||jsonb_build_object('itemId',target); end if;
    if receipt.review_id<>review.id then
      select * into prior_review from public.tweet_pattern_review_items where id=receipt.review_id;
      if not found or prior_review.metadata->>'goalieNewsReviewCustody' is distinct from 'source_only'
        or receipt.assignments_sha is distinct from sha256(convert_to(jsonb_build_array(prior_review.review_assignments,prior_review.selected_highlights)::text,'UTF8'))
        or not public.same_ordinary_news_source_v1(review,prior_review,req.original_tweet_id)
        or req.original_tweet_id is null or current_card.original_tweet_id is distinct from req.original_tweet_id
        or current_card.card_status<>'draft' or req.card_status<>'published'
        or review.review_assignments is distinct from '[]'::jsonb or review.selected_highlights is distinct from '[]'::jsonb then
        return no_holder||jsonb_build_object('itemId',target); end if;
    elsif receipt.assignments_sha is distinct from expected_sha then return no_review; end if;
  end if;
  if exists(select from jsonb_to_recordset(p_players) p(player_id integer,player_name text,team_id bigint)
    where p.player_id is null or p.player_id<=0 or nullif(btrim(p.player_name),'') is null)
    or exists(select from jsonb_to_recordset(p_players) p(player_id integer) group by p.player_id having count(*)>1) then
    raise exception 'Invalid automatic News subjects' using errcode='22023';
  end if;
  req.metadata:=(req.metadata-'goalieWriteProtocol')||'{"ordinaryNewsWriteProtocol":"automatic_linked_v1"}'::jsonb;
  select coalesce(jsonb_agg(jsonb_build_array(p.player_id,p.player_name,p.team_id,'subject') order by p.player_id),'[]') into incoming_players
    from jsonb_to_recordset(p_players) p(player_id integer,player_name text,team_id bigint);
  select coalesce(jsonb_agg(jsonb_build_array(p.player_id,p.player_name,p.team_id,p.role) order by p.player_id),'[]') into previous_players
    from public.news_feed_item_players p where news_item_id=target;
  players_changed:=previous_players is distinct from incoming_players;
  stamp:=clock_timestamp();
  if target is null then
    insert into public.news_feed_items(source_review_item_id,source_tweet_id,original_tweet_id,source_url,tweet_url,source_label,source_account,
      team_id,team_abbreviation,headline,blurb,category,subcategory,card_status,observed_at,published_at,metadata,created_at,updated_at)
    values(review.id,req.source_tweet_id,req.original_tweet_id,req.source_url,req.tweet_url,req.source_label,req.source_account,
      req.team_id,req.team_abbreviation,req.headline,req.blurb,req.category,req.subcategory,req.card_status,req.observed_at,req.published_at,req.metadata,stamp,stamp)
    on conflict(original_tweet_id) do nothing returning id into target;
    if target is null then
      select id into target from public.news_feed_items where original_tweet_id=req.original_tweet_id;
      return jsonb_build_object('action','duplicate_original','itemId',target,'assignmentsSynced',0); end if;
    result_action:='inserted';
  else
    req.published_at:=coalesce(current_card.published_at,req.published_at);
    changed:= (current_card.source_review_item_id,current_card.source_tweet_id,current_card.original_tweet_id,current_card.source_url,current_card.tweet_url,
      current_card.source_label,current_card.source_account,current_card.team_id,current_card.team_abbreviation,current_card.headline,current_card.blurb,
      current_card.category,current_card.subcategory,current_card.card_status,current_card.observed_at,current_card.published_at,current_card.metadata#-'{automation,generatedAt}')
      is distinct from (review.id,req.source_tweet_id,req.original_tweet_id,req.source_url,req.tweet_url,req.source_label,req.source_account,
      req.team_id,req.team_abbreviation,req.headline,req.blurb,req.category,req.subcategory,req.card_status,req.observed_at,req.published_at,req.metadata#-'{automation,generatedAt}');
    if changed then
      update public.news_feed_items set source_review_item_id=review.id,source_tweet_id=req.source_tweet_id,original_tweet_id=req.original_tweet_id,
      source_url=req.source_url,tweet_url=req.tweet_url,source_label=req.source_label,source_account=req.source_account,team_id=req.team_id,
      team_abbreviation=req.team_abbreviation,headline=req.headline,blurb=req.blurb,category=req.category,subcategory=req.subcategory,
      card_status=req.card_status,observed_at=req.observed_at,published_at=req.published_at,metadata=req.metadata,updated_at=stamp where id=target;
    end if;
    result_action:=case when changed or players_changed then 'updated' else 'unchanged' end;
  end if;
  if players_changed then
    delete from public.news_feed_item_players where news_item_id=target;
    insert into public.news_feed_item_players(news_item_id,player_id,player_name,team_id,role,created_at,updated_at)
    select target,p.player_id,p.player_name,p.team_id,'subject',stamp,stamp from jsonb_to_recordset(p_players) p(player_id integer,player_name text,team_id bigint);
  end if;
  if jsonb_array_length(p_review_assignments)>0 and review.review_assignments='[]' and review.selected_highlights='[]' then
    highlights:=public.news_automatic_highlights_v1(p_review_assignments);
    update public.tweet_pattern_review_items set review_assignments=p_review_assignments,selected_highlights=highlights,updated_at=stamp where id=review.id;
    expected_sha:=sha256(convert_to(jsonb_build_array(p_review_assignments,highlights)::text,'UTF8'));
    insert into public.news_automation_suggestions(review_id,assignments_sha) values(review.id,expected_sha)
      on conflict(review_id) do update set assignments_sha=excluded.assignments_sha;
    attached:=1;
  end if;
  if result_action<>'unchanged' or attached>0 then
    insert into public.news_automation_ownership(card_id,review_id,assignments_sha) values(target,review.id,expected_sha)
    on conflict(card_id) do update set review_id=excluded.review_id,assignments_sha=excluded.assignments_sha;
  end if;
  return jsonb_build_object('itemId',target,'action',result_action,'assignmentsSynced',attached);
end;
$$;
revoke all on function public.write_automatic_linked_news_v1(jsonb,jsonb,jsonb,jsonb,jsonb) from public, anon, authenticated;
grant execute on function public.write_automatic_linked_news_v1(jsonb,jsonb,jsonb,jsonb,jsonb) to service_role;

create or replace function public.write_linked_goalie_news_v1(
  p_mode text, p_expected_review jsonb, p_card jsonb, p_players jsonb
) returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  requested public.news_feed_items%rowtype;
  locked_review public.tweet_pattern_review_items%rowtype;
  source_review public.tweet_pattern_review_items%rowtype;
  sibling_ids uuid[] := '{}';
  winner uuid;
  saved uuid;
  write_time timestamptz;
  target_id uuid;
  target_review uuid;
  ordinary_related uuid[];
  related_origin text;
  starter_suggestions jsonb;
  starter_highlights jsonb;
  attached integer := 0;
  preserve_original_id text;
  result_action text := 'inserted';
begin
  if p_mode is null or p_mode not in ('automatic_starter', 'manual_linked','manual_linked_existing')
    or jsonb_typeof(p_card) is distinct from 'object'
    or jsonb_typeof(p_players) is distinct from 'array' then
    raise exception 'Invalid linked News write' using errcode = '22023';
  end if;
  select * into requested from jsonb_populate_record(null::public.news_feed_items, p_card);
  select * into source_review from public.tweet_pattern_review_items where id=requested.source_review_item_id;
  if not found and p_mode<>'automatic_starter' then
    raise exception 'The linked News review no longer exists' using errcode='23503';
  end if;
  perform public.lock_news_source_keys_v1(array[source_review.tweet_id,source_review.quoted_tweet_id,requested.original_tweet_id]);
  if p_mode = 'automatic_starter' then
    select * into source_review from public.tweet_pattern_review_items where id = requested.source_review_item_id;
    if requested.original_tweet_id = requested.source_tweet_id then
      select coalesce(array_agg(quoted.id), '{}') into sibling_ids from public.tweet_pattern_review_items quoted
        where quoted.quoted_tweet_id = requested.original_tweet_id
          and public.same_confirmed_goalie_review_v1(source_review, quoted, requested.original_tweet_id, requested.source_url,
            requested.team_id, (p_players->0->>'player_id')::integer);
    else
      select coalesce(array_agg(native.id), '{}') into sibling_ids from public.tweet_pattern_review_items native
        where native.tweet_id = requested.original_tweet_id
          and public.same_confirmed_goalie_review_v1(native, source_review, requested.original_tweet_id, requested.source_url,
            requested.team_id, (p_players->0->>'player_id')::integer);
    end if;
  end if;
  if p_mode in ('manual_linked','manual_linked_existing') then
    select array_agg(id order by id) into sibling_ids from public.tweet_pattern_review_items
      where tweet_id=any(array[source_review.tweet_id,source_review.quoted_tweet_id])
         or quoted_tweet_id=any(array[source_review.tweet_id,source_review.quoted_tweet_id]);
  end if;
  -- All automatic siblings take row locks in the same order. A direct human
  -- decision locks its own row, which participates in this publication check.
  perform 1 from public.tweet_pattern_review_items
    where id = any(array_append(sibling_ids, requested.source_review_item_id)) order by id for update;
  select * into locked_review from public.tweet_pattern_review_items where id = requested.source_review_item_id;
  if not found then
    if p_mode = 'manual_linked' then
      raise exception 'The linked News review no longer exists' using errcode = '23503';
    end if;
    return jsonb_build_object('action', 'protected_review', 'itemId', null);
  end if;

  if (locked_review.tweet_id,locked_review.quoted_tweet_id) is distinct from (source_review.tweet_id,source_review.quoted_tweet_id) then
    return jsonb_build_object('action','protected_review','itemId',null);
  end if;
  if p_mode = 'automatic_starter' then
    if p_expected_review is null or jsonb_typeof(p_expected_review) is distinct from 'object'
      or not (p_expected_review ?& array['updated_at','review_text','raw_text','enriched_text','quoted_text','metadata'])
      or exists (
        select from jsonb_each(p_expected_review) expected
        where expected.value is distinct from to_jsonb(locked_review)->expected.key
          and expected.key not in ('updated_at','source_created_at','automatic_review_assignments')
      )
      or (p_expected_review->>'updated_at')::timestamptz is distinct from locked_review.updated_at
      or (p_expected_review->>'source_created_at')::timestamptz is distinct from locked_review.source_created_at
      or locked_review.review_status <> 'pending'
      or locked_review.metadata->>'goalieNewsReviewCustody' = 'protected_decision'
      or (locked_review.created_at is distinct from locked_review.updated_at
        and (locked_review.metadata->>'goalieNewsReviewCustody') is distinct from 'source_only')
      or locked_review.reviewed_at is not null or locked_review.reviewed_category is not null
      or locked_review.reviewed_subcategory is not null or locked_review.notes is not null
      or locked_review.review_assignments <> '[]'::jsonb or locked_review.selected_highlights <> '[]'::jsonb
      or locked_review.metadata->>'answerKey' is not null then
      return jsonb_build_object('action', 'protected_review', 'itemId', null);
    end if;
    if requested.category is distinct from 'GOALIE START'
      or requested.subcategory is distinct from 'CONFIRMED STARTER'
      or requested.card_status is distinct from 'published'
      or requested.source_tweet_id is null or requested.source_tweet_id is distinct from locked_review.tweet_id
      or requested.original_tweet_id is null or requested.original_tweet_id !~ '^[0-9]+$'
      or requested.source_url is null or requested.source_url !~ ('^https://x\.com/[A-Za-z0-9_]{1,15}/status/' || requested.original_tweet_id || '$')
      or requested.team_id is null or jsonb_array_length(p_players) <> 1
      or coalesce((p_players->0->>'player_id')::integer, 0) <= 0
      or (p_players->0->>'team_id')::bigint is distinct from requested.team_id
      or nullif(trim(p_players->0->>'player_name'), '') is null then
      return jsonb_build_object('action', 'protected_review', 'itemId', null);
    end if;
    if exists (select from public.tweet_pattern_review_items sibling where sibling.id = any(sibling_ids)
        and (public.same_confirmed_goalie_review_v1(sibling, locked_review, requested.original_tweet_id, requested.source_url,
          requested.team_id, (p_players->0->>'player_id')::integer)
          or public.same_confirmed_goalie_review_v1(locked_review, sibling, requested.original_tweet_id, requested.source_url,
            requested.team_id, (p_players->0->>'player_id')::integer))
        and (sibling.review_status = 'ignored' or sibling.metadata->>'goalieNewsReviewCustody' = 'protected_decision'
          or sibling.reviewed_category = 'GOALIE START' or sibling.metadata->>'answerKey' is not null
          or exists (select from public.news_feed_items card where card.source_review_item_id = sibling.id))) then
      return jsonb_build_object('action', 'protected_review', 'itemId', null);
    end if;
    select id into winner from public.news_feed_items
      where source_review_item_id = locked_review.id order by created_at desc, id limit 1;
    if winner is not null then
      return jsonb_build_object('action', 'protected_existing', 'itemId', winner);
    end if;
    requested.metadata := jsonb_set(coalesce(requested.metadata, '{}'::jsonb), '{goalieWriteProtocol}', '"fresh_confirmed_goalie_v1"');
  else
    -- A stale editor still creating the card can take ownership of a starter
    -- published during their review. Unrelated existing cards keep their own paths.
    select id into winner from public.news_feed_items
      where source_review_item_id = locked_review.id
        and metadata->>'goalieWriteProtocol' = 'fresh_confirmed_goalie_v1'
      order by created_at desc, id limit 1;
    if winner is null and locked_review.parser_classification = 'goalie_start' then
      -- An editor arriving second can replace the one atomic card on these
      -- same source bytes and goalie event instead of creating a duplicate.
      select card.id into winner from public.news_feed_items card
        join public.tweet_pattern_review_items sibling on sibling.id = card.source_review_item_id
        join public.news_feed_item_players player on player.news_item_id = card.id
        where card.original_tweet_id = coalesce(locked_review.quoted_tweet_id, locked_review.tweet_id)
          and card.metadata->>'goalieWriteProtocol' = 'fresh_confirmed_goalie_v1'
          and (public.same_confirmed_goalie_review_v1(locked_review, sibling, card.original_tweet_id, card.source_url,
            card.team_id, player.player_id)
            or public.same_confirmed_goalie_review_v1(sibling, locked_review, card.original_tweet_id, card.source_url,
              card.team_id, player.player_id));
    end if;
    if p_mode='manual_linked_existing' then
      target_id:=(p_card->>'target_item_id')::uuid;
      select id,original_tweet_id,source_review_item_id into winner,preserve_original_id,target_review
        from public.news_feed_items where id=target_id for update;
      if winner is null or target_review is distinct from locked_review.id then
        return jsonb_build_object('itemId',target_id,'action','protected_existing');
      end if;
    elsif winner is null then
      -- An editor that first saw no card can adopt a single proven automatic winner. Historical/manual
      -- cards with an uncertain relationship do not grant write authority over another review.
      select array_agg(c.id order by c.id) into ordinary_related
        from public.news_feed_items c join public.news_automation_ownership o on o.card_id=c.id and o.review_id=c.source_review_item_id
        where c.source_review_item_id=locked_review.id
           or (c.source_review_item_id=any(sibling_ids) and c.original_tweet_id=any(array[locked_review.tweet_id,locked_review.quoted_tweet_id]));
      if cardinality(ordinary_related)>1 then
        return jsonb_build_object('itemId',null,'action','protected_existing');
      elsif cardinality(ordinary_related)=1 then
        winner:=ordinary_related[1];
        perform 1 from public.news_feed_items where id=winner for update;
        perform 1 from public.news_automation_ownership where card_id=winner for update;
        if not found then return jsonb_build_object('itemId',winner,'action','protected_existing'); end if;
        select source_review_item_id,original_tweet_id into target_review,preserve_original_id from public.news_feed_items where id=winner;
        if target_review<>locked_review.id and not public.same_ordinary_news_source_v1(locked_review,
             (select r from public.tweet_pattern_review_items r where r.id=target_review),preserve_original_id) then
          return jsonb_build_object('itemId',winner,'action','protected_existing');
        end if;
      end if;
    end if;
    requested.original_tweet_id := null;
    requested.metadata := coalesce(requested.metadata, '{}'::jsonb) - array['goalieWriteProtocol','ordinaryNewsWriteProtocol'];
  end if;

  write_time := clock_timestamp();
  if winner is not null then
    update public.news_feed_items set
      source_review_item_id = locked_review.id, source_tweet_id = requested.source_tweet_id, source_url = requested.source_url, tweet_url = requested.tweet_url,
      source_label = requested.source_label, source_account = requested.source_account, team_id = requested.team_id,
      team_abbreviation = requested.team_abbreviation, headline = requested.headline, blurb = requested.blurb,
      category = requested.category, subcategory = requested.subcategory, card_status = requested.card_status,
      observed_at = requested.observed_at, published_at = requested.published_at, metadata = requested.metadata, updated_at = write_time
      where id=winner and (p_mode='manual_linked_existing' or metadata->>'goalieWriteProtocol'='fresh_confirmed_goalie_v1'
        or exists(select from public.news_automation_ownership o where o.card_id=winner)) returning id into saved;
    if saved is null then
      return jsonb_build_object('action', 'protected_existing', 'itemId', winner);
    end if;
    delete from public.news_feed_item_players where news_item_id = saved;
    result_action := 'updated';
  else
    insert into public.news_feed_items (
      source_review_item_id, source_tweet_id, original_tweet_id, source_url, tweet_url,
      source_label, source_account, team_id, team_abbreviation, headline, blurb, category, subcategory,
      card_status, observed_at, published_at, metadata, created_at, updated_at
    ) values (
      locked_review.id, requested.source_tweet_id, requested.original_tweet_id, requested.source_url, requested.tweet_url,
      requested.source_label, requested.source_account, requested.team_id, requested.team_abbreviation, requested.headline,
      requested.blurb, requested.category, requested.subcategory, requested.card_status, requested.observed_at,
      case when p_mode = 'automatic_starter' then write_time else requested.published_at end,
      requested.metadata, write_time, write_time
    ) on conflict (original_tweet_id) do nothing returning id into saved;
    if saved is null then
      select id into winner from public.news_feed_items where original_tweet_id = requested.original_tweet_id;
      return jsonb_build_object('action', 'duplicate_original', 'itemId', winner);
    end if;
  end if;

  insert into public.news_feed_item_players (news_item_id, player_id, player_name, team_id, role, created_at, updated_at)
    select saved, player.player_id, player.player_name, player.team_id, 'subject', write_time, write_time
    from jsonb_to_recordset(p_players) player(player_id integer, player_name text, team_id integer);
  if p_mode='automatic_starter' then
    starter_suggestions:=coalesce(p_expected_review->'automatic_review_assignments','[]'::jsonb);
    starter_highlights:=public.news_automatic_highlights_v1(starter_suggestions);
    if jsonb_array_length(starter_suggestions)>0 then
      update public.tweet_pattern_review_items set review_assignments=starter_suggestions,selected_highlights=starter_highlights,
        updated_at=write_time where id=locked_review.id;
      insert into public.news_automation_suggestions(review_id,assignments_sha)
        values(locked_review.id,sha256(convert_to(jsonb_build_array(starter_suggestions,starter_highlights)::text,'UTF8')))
        on conflict(review_id) do update set assignments_sha=excluded.assignments_sha;
      attached:=1;
    end if;
  end if;
  return jsonb_build_object('action',result_action,'itemId',saved,'assignmentsSynced',attached);
end;
$$;

revoke all on function public.write_linked_goalie_news_v1(text, jsonb, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.write_linked_goalie_news_v1(text, jsonb, jsonb, jsonb) to service_role;

commit;
