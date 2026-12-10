-- Install alongside the legacy sender. The delivery switch snapshots markers
-- only after the old serving deployment and all in-flight requests have drained.
alter table public.lineup_unresolved_player_names
  add column alias_review_reopens integer not null default 0;
create function public.count_player_alias_review_reopen()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  -- The approval RPC scopes this marker to its receipt-verified restore UPDATE.
  -- Consume it once so a later operator reopen in this transaction still counts.
  if old.status = 'resolved' and new.status = 'pending'
    and current_setting('fhfh.player_alias_receipt_rollback_row', true) = new.id::text
    and old.metadata#>>'{backlogReviewApproval,action}' in ('occurrence','reusable')
    and not (new.metadata ? 'backlogReviewApproval') then
    perform set_config('fhfh.player_alias_receipt_rollback_row', '', true);
    return new;
  end if;
  new.alias_review_reopens := old.alias_review_reopens + 1;
  return new;
end;
$$;
revoke all on function public.count_player_alias_review_reopen() from public, anon, authenticated;
create trigger count_player_alias_review_reopen before update of status on public.lineup_unresolved_player_names
  for each row when (old.status in ('resolved','ignored') and new.status = 'pending')
  execute function public.count_player_alias_review_reopen();

create view public.player_alias_digest_occurrences with (security_invoker = true) as
with pending as (
  select q.*,
    encode(sha256(convert_to((to_jsonb(q) - 'created_at' - 'updated_at')::text, 'UTF8')), 'hex') as queue_fingerprint,
    array(select distinct player from jsonb_array_elements_text(
      case when jsonb_typeof(metadata->'splitPlayerIds') = 'array' then metadata->'splitPlayerIds' else '[]'::jsonb end
    ) as player where player ~ '^[1-9][0-9]*$' order by player) as split_players,
    array(select distinct candidate from jsonb_array_elements_text(
      case when jsonb_typeof(metadata->'candidates') = 'array' then metadata->'candidates' else '[]'::jsonb end
    ) as candidate order by candidate) as candidates
  from public.lineup_unresolved_player_names q where status = 'pending'
), decisions as (
  select pending.*,
    case
      when team_id is not null and metadata->>'reviewKind' = 'missing_membership'
        and (resolved_player_id is not null or cardinality(split_players) > 0) then 'verify_membership'
      when resolved_player_id is null and resolved_alias_id is null and cardinality(split_players) = 0
        and coalesce(metadata->>'identityResolved', 'false') <> 'true'
        and nullif(trim(metadata->>'savedAlias'), '') is null
        and coalesce(metadata->>'resolutionScope','') <> 'occurrence' then 'review_identity'
    end as review_action
  from pending
), candidates_for_mail as (
  select decisions.*,
    coalesce(team_id::text, metadata->>'suggestedTeamId') as proposed_team,
    case when metadata->>'occurrenceOnly' = 'true' then metadata->>'primaryTweetId'
      else coalesce(metadata->>'quotedTweetId', tweet_id) end as original_id,
    strpos(context_text, raw_name) as span_start
  from decisions where review_action is not null
), verified_sources as materialized (
  select q.id, q.proposed_team, q.candidates, publication.time,
    extract(year from publication.local_date)::integer - (extract(month from publication.local_date) < 7)::integer as season_year
  from candidates_for_mail q
  cross join lateral (
    select time, (time at time zone 'America/New_York')::date as local_date
    from (select case when q.original_id ~ '^[1-9][0-9]{16,18}$'
      then to_timestamp((floor(q.original_id::numeric / 4194304) + 1288834974657) / 1000) end as time) t
  ) publication
  where q.review_action = 'review_identity' and publication.time is not null
    -- Provider timestamps can omit milliseconds. A different UTC second can
    -- be a carrier's clock and must not place candidates on a dated roster.
    and regexp_replace(q.metadata->>'sourcePublishedAt', '\.[0-9]{3,6}Z$', 'Z') =
      to_char(publication.time at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
    and q.proposed_team ~ '^[1-9][0-9]*$'
    and cardinality(q.candidates) > 0 and not exists (
      select from unnest(q.candidates) id where id is null or id !~ '^[1-9][0-9]{0,11}$')
    and q.span_start > 0 and q.metadata#>>'{evidence,text}' = q.raw_name
    -- Parser offsets are UTF-16 units. A matching substring elsewhere in the
    -- source or inside a printed initial + surname does not prove this decision.
    and strpos(substr(q.context_text, q.span_start + length(q.raw_name)), q.raw_name) = 0
    and left(q.context_text, q.span_start - 1) !~ '(^|[[:space:][:punct:]])[[:upper:]]\.[[:space:]]*$'
    and substr(q.context_text, q.span_start + length(q.raw_name), 1) !~ '[[:alnum:]_]'
    and (q.span_start = 1 or substr(q.context_text, q.span_start - 1, 1) !~ '[[:alnum:]_]')
    and q.metadata#>>'{evidence,start}' = (q.span_start - 1 + length(regexp_replace(
      left(q.context_text, q.span_start - 1), U&'[^\+010000-\+10FFFF]', '', 'g')))::text
    and q.metadata#>>'{evidence,end}' = (q.span_start - 1 + length(q.raw_name) + length(regexp_replace(
      left(q.context_text, q.span_start - 1 + length(q.raw_name)), U&'[^\+010000-\+10FFFF]', '', 'g')))::text
    and exists (
      select from (
        select source, tweet_id, quoted_tweet_id, team_id, source_handle, quoted_author_handle, primary_text_source,
          nhl_filter_status, raw_text, quoted_raw_text, metadata
        from public.line_source_snapshots where capture_key = q.metadata->>'captureKey'
        union all
        select source, tweet_id, quoted_tweet_id, team_id, source_handle, quoted_author_handle, primary_text_source,
          nhl_filter_status, raw_text, quoted_raw_text, metadata
        from public.lines_ccc where capture_key = q.metadata->>'captureKey'
      ) s
      where s.source = q.source and s.tweet_id = q.tweet_id
        and (s.team_id = q.team_id or (q.team_id is null and (s.team_id is null or s.team_id::text = q.proposed_team)))
        and (s.nhl_filter_status = 'accepted' or
          (s.nhl_filter_status = 'rejected_ambiguous' and q.metadata->>'reviewKind' = 'beat_only'))
        and s.metadata#>>'{interpretation,identityContext,basis}' = 'publication_roster'
        and s.metadata#>>'{interpretation,identityContext,sourcePublishedAt}' = q.metadata->>'sourcePublishedAt'
        and s.metadata#>>'{sourceProvenance,provider}' = 'fxtwitter'
        and case when s.primary_text_source = 'quoted_oembed' then
          s.quoted_tweet_id = q.original_id and s.metadata#>>'{sourceProvenance,quotedTweetId}' = q.original_id
          and nullif(s.quoted_author_handle, '') is not null
          and lower(s.quoted_author_handle) = lower(s.metadata#>>'{sourceProvenance,quotedAuthor}')
          and regexp_replace(s.quoted_raw_text, '^[[:space:]]+|[[:space:]]+$', '', 'g') = q.context_text
        else
          s.tweet_id = q.original_id and s.metadata#>>'{sourceProvenance,originalTweetId}' = q.original_id
          and s.metadata#>>'{sourceProvenance,postKind}' in ('post','quote')
          and s.metadata#>>'{sourceProvenance,timestampIsOriginal}' = 'true'
          and nullif(s.source_handle, '') is not null
          and lower(s.source_handle) = lower(s.metadata#>>'{sourceProvenance,originalAuthor}')
          and regexp_replace(s.raw_text, '^[[:space:]]+|[[:space:]]+$', '', 'g') = q.context_text
        end
    )
), dated_options as (
  select v.id, count(*) as available, array_agg(player_id order by player_id) as mail_candidates
  from verified_sources v
  cross join lateral (
    select player_id from (
      select r."playerId" as player_id, r."teamId" as team_id, true as roster
      from public.rosters r where r."playerId" = any(v.candidates::bigint[])
        and r."seasonId" = v.season_year * 10001 + 1 and r.created_at <= v.time
        and (r.ended_at > v.time or (r.ended_at is null and r.is_current))
      union all
      select m.player_id, m.team_id, m.membership_kind = 'roster'
      from public.tweet_player_memberships m where m.player_id = any(v.candidates::bigint[])
        and m.season_id = v.season_year * 10001 + 1 and m.verified_at <= v.time
        and (m.expires_at is null or m.expires_at > v.time)
    ) evidence
    where exists (select from public.fhfh_player_identities i
      where i.nhl_player_id = evidence.player_id and i.verification_status = 'verified' and i.merged_into_id is null)
    group by player_id having bool_or(roster) and count(distinct team_id) = 1 and min(team_id)::text = v.proposed_team
  ) verified_player
  group by v.id
), routed as (
  select q.*, opts.mail_candidates,
       case
         -- The manual review writer uses this state after it saves an identity
         -- whose team still needs reviewer-supplied membership evidence.
         when review_action = 'verify_membership'
           and (metadata->>'identityResolved' = 'true' or resolved_alias_id is not null) then 'reviewer_membership'
         when review_action = 'review_identity' and opts.available > 0
         then case
           -- The inference writer already binds the span and builds its candidate
           -- list from at-publication roster evidence for the selected original.
           when metadata->>'occurrenceOnly' = 'true' and metadata#>>'{evidence,origin}' = 'parser'
             and metadata->>'reason' = metadata->>'reviewKind'
           then case
             when team_id > 0 and metadata->>'suggestedTeamId' = team_id::text
               and metadata->>'reviewKind' in ('ambiguous_initials','ambiguous_name')
               and opts.available >= 2 then 'dated_ambiguity'
             when team_id > 0 and metadata->>'suggestedTeamId' = team_id::text
               and metadata->>'reviewKind' = 'fuzzy_name' then 'dated_fuzzy'
             when team_id is null and metadata->>'suggestedTeamId' ~ '^[1-9][0-9]*$'
               and metadata->>'reviewKind' = 'beat_only' then 'dated_beat'
           end
           when team_id > 0 and metadata->>'reviewKind' = 'ambiguous_identity' and metadata->>'reason' = 'ambiguous'
             and opts.available >= 2 then 'dated_ambiguity'
         end
       end as automatic_route
  from candidates_for_mail q left join dated_options opts using (id)
)
select id, created_at, updated_at, queue_fingerprint, raw_name, team_abbreviation, team_id, review_action,
       jsonb_build_array(normalized_name, team_id)::text as case_key,
       metadata->>'aliasReviewNotifiedAt' is not null as legacy_notified, automatic_route,
       case review_action when 'verify_membership' then
         -- Once the identity is chosen, parser guesses no longer change the task.
         jsonb_build_array(review_action, resolved_player_id, split_players, alias_review_reopens)
       when 'review_identity' then case when automatic_route is not null then
         -- Another report or lineup slot with the same choices does not create
         -- a different decision. A changed beat suggestion or choice set does.
         jsonb_build_array(review_action, alias_review_reopens, automatic_route,
           case when automatic_route = 'dated_beat' then metadata->>'suggestedTeamId' end, mail_candidates)
       else jsonb_build_array(
         review_action, alias_review_reopens,
         regexp_replace(coalesce(metadata->>'reviewKind', metadata->>'reason', ''), '^(line|pair|goalie)_[0-9]+_null_id$', '\1_null_id'),
         metadata->>'situation', metadata->>'suggestedTeamId',
         coalesce(metadata->>'occurrenceOnly', 'false'),
         lower(trim(coalesce(metadata#>>'{evidence,text}', metadata->>'contextAlias', normalized_name))),
         jsonb_typeof(metadata->'evidence') = 'object',
         candidates
       ) end end::text as review_state
from routed;

-- A verified handoff can route reviewed exceptions for the exact occurrence and
-- revision. Unrouted intake and infrastructure issues stay in the full queue.
create table public.player_alias_digest_handoffs (
  row_id uuid not null references public.lineup_unresolved_player_names(id) on delete cascade,
  reviewed_revision timestamptz not null,
  queue_fingerprint text not null,
  packet_sha256 text not null check (packet_sha256 ~ '^[a-f0-9]{64}$'),
  primary key (row_id, reviewed_revision, queue_fingerprint, packet_sha256)
);
alter table public.player_alias_digest_handoffs enable row level security;
revoke all on public.player_alias_digest_handoffs from public, anon, authenticated;
grant select, insert, delete on public.player_alias_digest_handoffs to service_role;

create function public.stage_player_alias_digest_handoffs(p_packet_sha256 text, p_occurrences jsonb)
returns integer language plpgsql security invoker set search_path = '' as $$
declare
  matched integer;
begin
  if jsonb_typeof(p_occurrences) is distinct from 'array'
     or p_packet_sha256 is distinct from encode(sha256(convert_to(p_occurrences::text, 'UTF8')), 'hex') then
    raise exception 'Invalid alias review handoff packet';
  end if;
  with requested as (
    select distinct * from jsonb_to_recordset(p_occurrences)
      as r(id uuid, updated_at timestamptz, queue_fingerprint text)
  ), current_rows as materialized (
    select o.id, o.updated_at, o.queue_fingerprint
    from requested r join public.player_alias_digest_occurrences o using (id, updated_at, queue_fingerprint)
  ), staged as (
    insert into public.player_alias_digest_handoffs(row_id, reviewed_revision, queue_fingerprint, packet_sha256)
    select id, updated_at, queue_fingerprint, p_packet_sha256 from current_rows
    on conflict do nothing
  )
  select count(*) into matched from current_rows;
  if matched <> jsonb_array_length(p_occurrences) then
    raise exception 'Stale, duplicate or ineligible alias review handoff';
  end if;
  return matched;
end;
$$;
revoke all on function public.stage_player_alias_digest_handoffs(text,jsonb) from public, anon, authenticated;
grant execute on function public.stage_player_alias_digest_handoffs(text,jsonb) to service_role;

create table public.player_alias_digest_seen (
  recipient_key text not null,
  case_key text not null,
  states text[] not null,
  primary key (recipient_key, case_key)
);
create table public.player_alias_digest_batches (
  id uuid primary key default gen_random_uuid(),
  recipient_key text not null,
  utc_day date not null,
  claimed_at timestamptz not null default clock_timestamp(),
  cases jsonb not null,
  provider_id text,
  not_sent_evidence text,
  check (provider_id is null or not_sent_evidence is null),
  unique (recipient_key, utc_day)
);
-- An ambiguous batch reserves only its original decisions. A later day may
-- deliver other decisions while the held ones await provider reconciliation.
create index player_alias_digest_open_batches on public.player_alias_digest_batches (recipient_key)
  where provider_id is null and not_sent_evidence is null;

alter table public.player_alias_digest_seen enable row level security;
alter table public.player_alias_digest_batches enable row level security;
revoke all on public.player_alias_digest_occurrences, public.player_alias_digest_seen,
  public.player_alias_digest_batches from public, anon, authenticated;
grant select on public.player_alias_digest_occurrences to service_role;
grant select, insert, update on public.player_alias_digest_seen, public.player_alias_digest_batches to service_role;

create function public.set_player_alias_digest_active(p_active boolean, p_last_legacy_day date default null)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  legacy_day date;
begin
  if p_active is null then raise exception 'Supply an alias delivery mode'; end if;
  perform pg_advisory_xact_lock(hashtextextended('player-alias-digest-cutover', 0));
  if exists (select from public.player_alias_digest_batches where recipient_key = 'legacy' and provider_id = 'cutover') = p_active then
    return false;
  end if;
  if exists (select from public.player_alias_digest_batches where recipient_key <> 'legacy') then
    raise exception 'Daily alias delivery has claimed mail; keep the daily ledger and sender on rollback';
  end if;
  if not p_active then
    update public.player_alias_digest_batches set provider_id = 'paused' where recipient_key = 'legacy';
    return true;
  end if;

  if p_last_legacy_day is null or p_last_legacy_day > (clock_timestamp() at time zone 'UTC')::date then
    raise exception 'Supply the UTC date of the final possible legacy submission';
  end if;
  if exists (select from public.tweet_pipeline_jobs where
      (job_key like 'alias-digest:%' or job_key like 'alias-mail:%') and status <> 'complete') then
    raise exception 'Legacy alias delivery has an unfinished receipt';
  end if;
  select greatest(p_last_legacy_day, max((updated_at at time zone 'UTC')::date)) into legacy_day
    from public.tweet_pipeline_jobs where job_key like 'alias-digest:%' and status = 'complete';
  if legacy_day > (clock_timestamp() at time zone 'UTC')::date then
    raise exception 'A legacy mail receipt is dated in the future';
  end if;

  insert into public.player_alias_digest_seen as seen (recipient_key, case_key, states)
    select 'legacy', case_key, array_agg(distinct review_state)
    from public.player_alias_digest_occurrences where legacy_notified group by case_key
    on conflict (recipient_key, case_key) do update set states = array(
      select distinct state from unnest(seen.states || excluded.states) state order by state);
  -- Legacy delivery did not record individual recipients. Apply the final
  -- possible legacy submission date to every mailbox.
  update public.player_alias_digest_batches set utc_day = legacy_day, provider_id = 'cutover', claimed_at = clock_timestamp()
    where recipient_key = 'legacy';
  if not found then
    insert into public.player_alias_digest_batches (recipient_key, utc_day, cases, provider_id)
      values ('legacy', legacy_day, '[]', 'cutover');
  end if;
  return true;
end;
$$;
revoke all on function public.set_player_alias_digest_active(boolean,date) from public, anon, authenticated;
grant execute on function public.set_player_alias_digest_active(boolean,date) to service_role;

create function public.claim_player_alias_digest(p_recipient text)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  utc_now timestamp;
  today date;
  batch public.player_alias_digest_batches%rowtype;
  selection jsonb;
  preview jsonb;
  quarantined integer;
  cutover_at timestamptz;
begin
  if p_recipient is null or p_recipient !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid recipient key';
  end if;
  perform pg_advisory_xact_lock_shared(hashtextextended('player-alias-digest-cutover', 0));
  select claimed_at into cutover_at from public.player_alias_digest_batches where recipient_key = 'legacy' and provider_id = 'cutover';
  if not found then
    return jsonb_build_object('status', 'paused');
  end if;
  perform pg_advisory_xact_lock(hashtextextended('player-alias-digest:' || p_recipient, 0));
  utc_now := clock_timestamp() at time zone 'UTC';
  today := utc_now::date;
  select count(*) into quarantined from public.player_alias_digest_batches
    where recipient_key = p_recipient and utc_day < today and provider_id is null and not_sent_evidence is null;
  select * into batch from public.player_alias_digest_batches
    where recipient_key = p_recipient and utc_day = today;
  if found then
    if batch.provider_id is null and batch.not_sent_evidence is null then
      return jsonb_build_object('status', 'unconfirmed', 'id', batch.id, 'quarantined', quarantined);
    end if;
    return jsonb_build_object('status', 'day_closed', 'quarantined', quarantined);
  end if;
  -- The route has a four-minute execution ceiling. Avoid starting a batch
  -- close enough to midnight to allow a submission on the next UTC date.
  if utc_now::time >= time '23:55' then
    return jsonb_build_object('status', 'day_closed', 'quarantined', quarantined);
  end if;
  if exists (select from public.player_alias_digest_batches
      where recipient_key = 'legacy' and utc_day >= today) then
    return jsonb_build_object('status', 'day_closed', 'quarantined', quarantined);
  end if;

  with grouped as (
    select case_key, min(created_at) as oldest,
           min(raw_name) as name,
           coalesce(min(team_abbreviation), 'Team ' || min(team_id)) as team,
           count(*) as occurrences, array_agg(distinct review_action order by review_action) as actions,
           array_agg(distinct review_state order by review_state) as states
    from public.player_alias_digest_occurrences o
    where (automatic_route is not null and (
        o.created_at >= cutover_at or (automatic_route = 'reviewer_membership' and o.updated_at >= cutover_at)))
      or exists (select from public.player_alias_digest_handoffs h
      where h.row_id = o.id and h.reviewed_revision = o.updated_at and h.queue_fingerprint = o.queue_fingerprint)
    group by case_key
  ), held_states as (
    select item.case_key, array_agg(distinct state) as states
    from public.player_alias_digest_batches b
    cross join lateral jsonb_to_recordset(b.cases) as item(case_key text, states text[])
    cross join lateral unnest(item.states) as state
    where b.recipient_key = p_recipient and b.utc_day < today
      and b.provider_id is null and b.not_sent_evidence is null
    group by item.case_key
  ), selected as (
    select g.case_key, g.oldest, g.name, g.team, g.occurrences, g.actions,
      array(select unnest(g.states) except select unnest(
        coalesce(seen.states, '{}') || coalesce(legacy.states, '{}') || coalesce(held.states, '{}')) order by 1) as states
    from grouped g
    left join public.player_alias_digest_seen seen on seen.recipient_key = p_recipient and seen.case_key = g.case_key
    left join public.player_alias_digest_seen legacy on legacy.recipient_key = 'legacy' and legacy.case_key = g.case_key
    left join held_states held on held.case_key = g.case_key
  )
  select jsonb_agg(to_jsonb(selected) - 'oldest' order by oldest, case_key) into selection
    from selected where cardinality(states) > 0;

  if selection is null then return jsonb_build_object('status', 'no_changes', 'quarantined', quarantined); end if;
  insert into public.player_alias_digest_batches (recipient_key, utc_day, cases)
    values (p_recipient, today, selection) returning * into batch;
  select jsonb_agg(item - 'states' - 'case_key' order by ordinal) into preview
    from jsonb_array_elements(selection) with ordinality as shown(item, ordinal) where ordinal <= 25;
  return jsonb_build_object('status', 'claimed', 'id', batch.id, 'cases', preview,
    'total', jsonb_array_length(selection), 'quarantined', quarantined);
end;
$$;

create function public.confirm_player_alias_digest(p_batch uuid, p_provider_id text)
returns void language plpgsql security invoker set search_path = '' as $$
declare
  batch public.player_alias_digest_batches%rowtype;
begin
  if nullif(trim(p_provider_id), '') is null then raise exception 'Missing provider receipt'; end if;
  select * into strict batch from public.player_alias_digest_batches where id = p_batch for update;
  if batch.recipient_key = 'legacy' or batch.not_sent_evidence is not null then
    raise exception 'Alias digest batch cannot be confirmed';
  end if;
  if batch.provider_id = p_provider_id then return; end if;
  if batch.provider_id is not null then raise exception 'Conflicting provider receipt'; end if;
  insert into public.player_alias_digest_seen as seen (recipient_key, case_key, states)
    select batch.recipient_key, item.case_key, item.states
    from jsonb_to_recordset(batch.cases) as item(case_key text, states text[])
    on conflict (recipient_key, case_key) do update set states = array(
      select distinct state from unnest(seen.states || excluded.states) state order by state
    );
  update public.player_alias_digest_batches set provider_id = p_provider_id where id = p_batch;
end;
$$;
-- Record only definitive evidence of non-acceptance after the sending route
-- has drained. The failed day stays closed. Its unmailed decisions can return.
create function public.mark_player_alias_digest_not_sent(p_batch uuid, p_evidence text)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  if p_evidence is null or length(trim(p_evidence)) not between 1 and 500 then
    raise exception 'Supply a provider or application evidence reference';
  end if;
  update public.player_alias_digest_batches set not_sent_evidence = trim(p_evidence)
    where id = p_batch and recipient_key <> 'legacy' and provider_id is null
      and (not_sent_evidence is null or not_sent_evidence = trim(p_evidence))
      and claimed_at < clock_timestamp() - interval '5 minutes';
  if not found then raise exception 'Alias digest batch is still in flight or already reconciled'; end if;
end;
$$;
revoke all on function public.claim_player_alias_digest(text), public.confirm_player_alias_digest(uuid, text),
  public.mark_player_alias_digest_not_sent(uuid,text)
  from public, anon, authenticated;
grant execute on function public.claim_player_alias_digest(text), public.confirm_player_alias_digest(uuid, text),
  public.mark_player_alias_digest_not_sent(uuid,text)
  to service_role;
