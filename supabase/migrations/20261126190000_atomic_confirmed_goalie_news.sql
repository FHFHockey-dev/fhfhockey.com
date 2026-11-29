begin;

-- Preserve stored custody even when a source sync's INSERT trigger marks
-- its EXCLUDED row. A duplicate delivery cannot certify a legacy row.
create function public.preserve_goalie_news_review_custody_v1()
returns trigger language plpgsql security invoker set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.review_status = 'pending' and new.reviewed_at is null and new.reviewed_category is null
      and new.reviewed_subcategory is null and new.notes is null and new.review_assignments = '[]'::jsonb
      and new.selected_highlights = '[]'::jsonb and new.metadata->>'answerKey' is null
      and new.created_at = new.updated_at then
      new.metadata := new.metadata || '{"goalieNewsReviewCustody":"source_only"}'::jsonb;
    end if;
  elsif old.metadata->>'goalieNewsReviewCustody' = 'protected_decision'
    or old.review_status in ('ignored','reviewed') or new.review_status in ('ignored','reviewed') then
    new.metadata := new.metadata || '{"goalieNewsReviewCustody":"protected_decision"}'::jsonb;
  elsif old.metadata->>'goalieNewsReviewCustody' = 'source_only' then
    new.metadata := new.metadata || '{"goalieNewsReviewCustody":"source_only"}'::jsonb;
  else
    new.metadata := new.metadata - 'goalieNewsReviewCustody';
  end if;
  return new;
end;
$$;
revoke all on function public.preserve_goalie_news_review_custody_v1() from public, anon, authenticated;
grant execute on function public.preserve_goalie_news_review_custody_v1() to service_role;

create trigger preserve_goalie_news_review_custody
before insert or update on public.tweet_pattern_review_items
for each row execute function public.preserve_goalie_news_review_custody_v1();

-- The two inputs must carry the same direct goalie claim. A different body,
-- club, event or category can have its own editorial decision.
create function public.same_confirmed_goalie_review_v1(
  p_native public.tweet_pattern_review_items, p_quote public.tweet_pattern_review_items,
  p_original text, p_source_url text, p_team bigint, p_goalie integer
) returns boolean
language sql immutable security invoker set search_path = ''
as $$
  select p_native.tweet_id = p_original and p_quote.quoted_tweet_id = p_original
    and lower(p_native.source_url) = lower(p_source_url) and lower(p_quote.source_url) = lower(p_source_url)
    and p_native.team_id = p_team and p_quote.team_id = p_team
    and p_native.parser_classification = 'goalie_start' and p_quote.parser_classification = 'goalie_start'
    and btrim(regexp_replace(p_native.review_text, '^RT @[A-Za-z0-9_]{1,15}:[[:space:]]*', '', 'i')) = btrim(p_quote.quoted_text)
    and exists (
      select from jsonb_array_elements(case when jsonb_typeof(p_native.metadata#>'{retainedInterpretation,events}') = 'array'
                  then p_native.metadata#>'{retainedInterpretation,events}' else '[]'::jsonb end) src
      join jsonb_array_elements(case when jsonb_typeof(p_quote.metadata#>'{retainedInterpretation,events}') = 'array'
                  then p_quote.metadata#>'{retainedInterpretation,events}' else '[]'::jsonb end) candidate
        on src#>>'{evidence,text}' = candidate#>>'{evidence,text}'
      where src @> jsonb_build_object('kind','goalie','state','confirmed','goalieRole','starter','teamId',p_team,'playerId',p_goalie)
        and candidate @> jsonb_build_object('kind','goalie','state','confirmed','goalieRole','starter','teamId',p_team,'playerId',p_goalie)
    );
$$;
revoke all on function public.same_confirmed_goalie_review_v1(public.tweet_pattern_review_items, public.tweet_pattern_review_items, text, text, bigint, integer)
  from public, anon, authenticated;
grant execute on function public.same_confirmed_goalie_review_v1(public.tweet_pattern_review_items, public.tweet_pattern_review_items, text, text, bigint, integer)
  to service_role;

-- Serialize new linked editorial saves with automatic starter publication. Existing
-- starter stories are never replaced by this automatic path.
create function public.write_linked_goalie_news_v1(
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
  result_action text := 'inserted';
begin
  if p_mode is null or p_mode not in ('automatic_starter', 'manual_linked')
    or jsonb_typeof(p_card) is distinct from 'object'
    or jsonb_typeof(p_players) is distinct from 'array' then
    raise exception 'Invalid linked News write' using errcode = '22023';
  end if;
  select * into requested from jsonb_populate_record(null::public.news_feed_items, p_card);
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

  if p_mode = 'automatic_starter' then
    if p_expected_review is null or jsonb_typeof(p_expected_review) is distinct from 'object'
      or not (p_expected_review ?& array['updated_at','review_text','raw_text','enriched_text','quoted_text','metadata'])
      or exists (
        select from jsonb_each(p_expected_review) expected
        where expected.value is distinct from to_jsonb(locked_review)->expected.key
          and expected.key not in ('updated_at', 'source_created_at')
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
    requested.original_tweet_id := null;
    requested.metadata := coalesce(requested.metadata, '{}'::jsonb) - 'goalieWriteProtocol';
  end if;

  write_time := clock_timestamp();
  if winner is not null then
    update public.news_feed_items set
      source_review_item_id = locked_review.id, source_tweet_id = requested.source_tweet_id, source_url = requested.source_url, tweet_url = requested.tweet_url,
      source_label = requested.source_label, source_account = requested.source_account, team_id = requested.team_id,
      team_abbreviation = requested.team_abbreviation, headline = requested.headline, blurb = requested.blurb,
      category = requested.category, subcategory = requested.subcategory, card_status = requested.card_status,
      observed_at = requested.observed_at, published_at = requested.published_at, metadata = requested.metadata, updated_at = write_time
      where id = winner and metadata->>'goalieWriteProtocol' = 'fresh_confirmed_goalie_v1' returning id into saved;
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
  return jsonb_build_object('action', result_action, 'itemId', saved);
end;
$$;

revoke all on function public.write_linked_goalie_news_v1(text, jsonb, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.write_linked_goalie_news_v1(text, jsonb, jsonb, jsonb) to service_role;

commit;
