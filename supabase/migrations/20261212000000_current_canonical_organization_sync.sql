-- RSO ticket 1 (TJ 2026-12-08): signings and trades activate canonical identities by themselves.
--
-- update-players (the nightly official NHL roster refresh) already calls this RPC behind
-- CURRENT_CANONICAL_ROSTER_SYNC_ENABLED (web/pages/api/v1/db/update-players.ts), with the hashed receipt built by
-- web/lib/sources/currentOrganizationSync.ts. The function never existed, so a rostered player whose identity was
-- inactive or a prospect (Vladimir Tarasenko, signed by NYR) never reached the RSO catalog, which admits only
-- verified, unmerged active_nhl identities.
--
-- What it does, in one transaction:
--   * Checks the receipt: sha256 of the exact text, version, source kind, complete, a fresh observedAt, between 600
--     and 2000 unique players. Every player must hold the current membership that upsert_current_roster_membership
--     stamped in the same refresh (rosters.official_seen_at >= observedAt - 5 minutes). Any failure raises; nothing
--     is written.
--   * For each player with one verified, unmerged, non-retired identity that is not already active_nhl on that team:
--     sets lifecycle active_nhl, the team and the organization; records the receipt and the previous values in
--     source_provenance.currentCanonicalOrganizationSync; and keeps one current official_nhl_current_roster row in
--     fhfh_player_organization_history (its own source only; other sources keep their rows).
--   * Skips, and reports, players with no identity, a merged or unverified identity, or a retired one.
--   * Never deactivates anyone. Absence from a refresh is not evidence of leaving the NHL (rosters keep stale
--     training-camp memberships too), so v1 only activates and moves.
-- Returns {receiptHash, seasonId, observedAt, players, changedIds, unchanged, skipped}, the shape the caller checks.

create or replace function public.sync_current_canonical_organizations(p_receipt_text text, p_receipt_hash text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  receipt jsonb;
  season_id bigint;
  observed_at timestamptz;
  player_count integer;
  entry record;
  ident public.fhfh_player_identities%rowtype;
  changed bigint[] := '{}';
  skipped jsonb := '[]'::jsonb;
  unchanged integer := 0;
begin
  if p_receipt_text is null or p_receipt_hash is null or p_receipt_hash !~ '^[0-9a-f]{64}$'
     or pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_receipt_text, 'UTF8')), 'hex') <> p_receipt_hash then
    raise exception using errcode = '22023', message = 'CANONICAL_SYNC_RECEIPT_HASH';
  end if;
  begin
    receipt := p_receipt_text::jsonb;
  exception when others then
    raise exception using errcode = '22023', message = 'CANONICAL_SYNC_RECEIPT_JSON';
  end;
  if pg_catalog.jsonb_typeof(receipt) <> 'object'
     or receipt->>'version' is distinct from 'current-canonical-organization-sync-v1'
     or receipt->>'sourceKind' is distinct from 'official_nhl_current_roster'
     or receipt->'complete' is distinct from 'true'::jsonb
     or pg_catalog.jsonb_typeof(receipt->'seasonId') is distinct from 'number'
     or pg_catalog.jsonb_typeof(receipt->'observedAt') is distinct from 'string'
     or pg_catalog.jsonb_typeof(receipt->'players') is distinct from 'array' then
    raise exception using errcode = '22023', message = 'CANONICAL_SYNC_RECEIPT_SHAPE';
  end if;
  season_id := (receipt->>'seasonId')::bigint;
  observed_at := (receipt->>'observedAt')::timestamptz;
  if observed_at < pg_catalog.now() - interval '36 hours' or observed_at > pg_catalog.now() + interval '5 minutes' then
    raise exception using errcode = '22023', message = 'CANONICAL_SYNC_RECEIPT_STALE';
  end if;
  player_count := pg_catalog.jsonb_array_length(receipt->'players');
  if player_count < 600 or player_count > 2000
     or (select pg_catalog.count(distinct (p->>'nhlPlayerId')) from pg_catalog.jsonb_array_elements(receipt->'players') p) <> player_count then
    raise exception using errcode = '22023', message = 'CANONICAL_SYNC_RECEIPT_INCOMPLETE';
  end if;
  if exists (
    select 1 from pg_catalog.jsonb_to_recordset(receipt->'players') as p("nhlPlayerId" bigint, "teamId" smallint, "organizationName" text)
    where p."nhlPlayerId" is null or p."teamId" is null or pg_catalog.btrim(coalesce(p."organizationName", '')) = ''
      or not exists (select 1 from public.rosters r where r."playerId" = p."nhlPlayerId" and r."seasonId" = season_id
        and r."teamId" = p."teamId" and r.is_current and r.official_seen_at >= observed_at - interval '5 minutes')) then
    raise exception using errcode = '22023', message = 'CANONICAL_SYNC_MEMBERSHIP_MISMATCH';
  end if;

  -- One sync at a time.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('public.sync_current_canonical_organizations'));

  for entry in
    select p."nhlPlayerId" as nhl_id, p."teamId" as team_id, pg_catalog.btrim(p."organizationName") as organization,
           p."sourceUrl" as source_url
    from pg_catalog.jsonb_to_recordset(receipt->'players') as p("nhlPlayerId" bigint, "teamId" smallint, "organizationName" text, "sourceUrl" text)
    order by 1
  loop
    select * into ident from public.fhfh_player_identities i where i.nhl_player_id = entry.nhl_id for update;
    if not found then
      skipped := skipped || pg_catalog.jsonb_build_object('nhlPlayerId', entry.nhl_id, 'teamId', entry.team_id, 'reason', 'no_identity');
      continue;
    end if;
    if ident.merged_into_id is not null or ident.verification_status <> 'verified' or ident.lifecycle_status = 'retired' then
      skipped := skipped || pg_catalog.jsonb_build_object('nhlPlayerId', entry.nhl_id, 'teamId', entry.team_id, 'identityId', ident.id,
        'reason', case when ident.merged_into_id is not null then 'merged_identity'
                       when ident.verification_status <> 'verified' then 'identity_' || ident.verification_status
                       else 'retired' end);
      continue;
    end if;
    if ident.lifecycle_status = 'active_nhl' and ident.current_nhl_team_id is not distinct from entry.team_id then
      unchanged := unchanged + 1;
      continue;
    end if;

    update public.fhfh_player_organization_history h
    set is_current = false, effective_to = coalesce(h.effective_to, current_date)
    where h.fhfh_player_id = ident.id and h.source = 'official_nhl_current_roster' and h.is_current
      and h.nhl_team_id is distinct from entry.team_id;
    insert into public.fhfh_player_organization_history(fhfh_player_id, nhl_team_id, organization_name, organization_type,
      effective_from, is_current, source, source_confidence, source_provenance)
    values (ident.id, entry.team_id, entry.organization, 'nhl', current_date, true, 'official_nhl_current_roster', 1,
      pg_catalog.jsonb_build_object('receiptHash', p_receipt_hash, 'observedAt', observed_at, 'sourceUrl', entry.source_url))
    on conflict (fhfh_player_id, source) where is_current do nothing;

    update public.fhfh_player_identities
    set lifecycle_status = 'active_nhl', current_nhl_team_id = entry.team_id, current_organization_name = entry.organization,
        current_organization_type = 'nhl',
        source_provenance = source_provenance || pg_catalog.jsonb_build_object('currentCanonicalOrganizationSync',
          pg_catalog.jsonb_build_object('receiptHash', p_receipt_hash, 'observedAt', observed_at, 'sourceUrl', entry.source_url,
            'previous', pg_catalog.jsonb_build_object('lifecycle_status', ident.lifecycle_status,
              'current_nhl_team_id', ident.current_nhl_team_id, 'current_organization_name', ident.current_organization_name,
              'current_organization_type', ident.current_organization_type)))
    where id = ident.id;
    changed := changed || ident.id;
  end loop;

  return pg_catalog.jsonb_build_object('receiptHash', p_receipt_hash, 'seasonId', season_id, 'observedAt', observed_at,
    'players', player_count, 'changedIds', pg_catalog.to_jsonb(changed), 'unchanged', unchanged, 'skipped', skipped);
end;
$$;

comment on function public.sync_current_canonical_organizations(text, text) is
  'Activates and moves canonical identities from a hashed, complete official NHL current-roster receipt (update-players, behind CURRENT_CANONICAL_ROSTER_SYNC_ENABLED). Never deactivates.';

revoke all on function public.sync_current_canonical_organizations(text, text) from public, anon, authenticated;
grant execute on function public.sync_current_canonical_organizations(text, text) to service_role;
