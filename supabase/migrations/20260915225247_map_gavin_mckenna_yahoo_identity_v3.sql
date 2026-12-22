-- Production ran the SQL below without the guard marked "fresh database". The guard only lets an empty database skip it.
do $migration$
declare
  identity_id bigint;
begin
  -- fresh database: no team rows, so there is no identity to map.
  if not exists (select 1 from public.teams where id = 10) then
    raise notice 'Skipped: no team rows here.';
    return;
  end if;
  select id into identity_id from public.fhfh_player_identities where nhl_player_id = 8486067;
  if identity_id is null then
    insert into public.fhfh_player_identities (
      nhl_player_id, canonical_name, first_name, last_name,
      canonical_position, current_nhl_team_id, current_organization_name,
      current_organization_type, lifecycle_status, verification_status,
      source_provenance, verified_at
    ) values (
      8486067, 'Gavin McKenna', 'Gavin', 'McKenna', 'L', 10,
      'Toronto Maple Leafs', 'nhl', 'active_prospect', 'verified',
      jsonb_build_object(
        'canonical_source', 'public.players',
        'projection_sources', jsonb_build_array(
          'PROJECTIONS_20262027_CULLEN_SKATERS',
          'PROJECTIONS_20262027_DOBBER_SKATERS',
          'PROJECTIONS_20262027_LAIDLAW_SKATERS'
        ),
        'nhl_player_id', 8486067,
        'yahoo_player_key', '477.p.33811',
        'schema_version', 1
      ),
      statement_timestamp()
    ) returning id into identity_id;
  end if;
  insert into public.fhfh_player_external_identities (
    fhfh_player_id, provider, external_player_id, context_key, season_id,
    is_primary, match_method, match_confidence, verification_status,
    source_provenance, verified_at, verified_by_system
  ) values (
    identity_id, 'yahoo', '477.p.33811', 'yahoo:game:477:season:2026', 20262027,
    false, 'exact_normalized_name_unique_position', 1.0000, 'verified',
    jsonb_build_object(
      'canonical_name', 'Gavin McKenna', 'nhl_player_id', 8486067,
      'nhl_team', 'TOR', 'yahoo_player_id', '33811',
      'yahoo_player_key', '477.p.33811', 'yahoo_player_name', 'Gavin McKenna',
      'yahoo_team', 'TOR', 'position', 'LW',
      'source_table', 'public.yahoo_players', 'schema_version', 1
    ),
    statement_timestamp(), 'user_approved:yahoo_2026_cutover_gavin_mckenna_v1'
  )
  on conflict (provider, context_key, external_player_id) do update
    set fhfh_player_id = excluded.fhfh_player_id,
        season_id = excluded.season_id,
        match_method = excluded.match_method,
        match_confidence = excluded.match_confidence,
        verification_status = excluded.verification_status,
        source_provenance = excluded.source_provenance,
        verified_at = excluded.verified_at,
        verified_by_system = excluded.verified_by_system;
end
$migration$;
