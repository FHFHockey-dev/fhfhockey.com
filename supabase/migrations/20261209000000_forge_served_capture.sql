-- NOT APPLIED. FORGE served capture (forge-rso F-12; TJ 2026-12-05 "Yes, replace with route (Recommended)": PRD
-- prd-forge-rso-natural-verification gates 2, 5 and 10 are replaced by this default-pattern capture). Applying it on the
-- hosted project needs TJ's own yes/no after the P6 freeze; so does the release carrying the route.
--
-- Supabase Cron -> forge_served_capture.fire_v1() -> one pg_net POST (Vault cron_secret as Bearer, WGO shape) ->
-- POST /api/v1/db/forge-served-capture on the production deployment -> two public apex GETs (Start Chart, single-day
-- RSO) -> per reader, public.forge_served_capture_chunk_v1 per 512 KiB part, then public.forge_served_capture_record_v1.
-- The database reassembles and re-hashes the exact bytes, adds the date's
-- FORGE issuance from its own tables, and keeps one insert-only receipt per (served date, reader).
--
-- Inert on apply: the cron job is created INACTIVE. Activate it only after the route's release is live and verified:
--   select cron.alter_job((select jobid from cron.job where jobname = 'forge-served-capture'), active := true);
-- Rollback: supabase/tests/forge_served_capture_rollback.sql (unschedules the job, drops the function, tables and schema; captured bytes go).
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

do $$ begin
  if to_regnamespace('cron') is null or to_regnamespace('net') is null or to_regnamespace('vault') is null then
    raise exception 'forge_served_capture needs pg_cron, pg_net and Vault';
  end if;
  if to_regclass('public.forge_runs') is null or to_regclass('public.forge_game_revisions') is null
     or to_regclass('public.player_forecast_source_observations') is null then
    raise exception 'forge_served_capture needs the FORGE run tables';
  end if;
end $$;

create schema forge_served_capture;
revoke all on schema forge_served_capture from public, anon, authenticated, service_role;

-- Private: the exact response bytes, in parts of at most 512 KiB, so no single Data API request exceeds about 0.7 MiB
-- (base64) whatever the gateway's body limit is, as long as it is at least 1 MiB (nginx's documented default
-- client_max_body_size; Supabase's gateway, Kong, runs on nginx). A 4 MiB body is 8 parts. Never exposed; reassemble with
-- string_agg(chunk, ''::bytea order by part). Parts are keyed by the body's SHA-256, so an abandoned attempt can never
-- mix with the parts of the body a receipt names.
create table forge_served_capture.body_chunks (
  served_date date not null,
  reader text not null check (reader in ('start_chart', 'rso_daily')),
  body_sha256 text not null check (body_sha256 ~ '^[0-9a-f]{64}$'),
  part smallint not null,
  parts smallint not null check (parts between 1 and 8),
  chunk bytea not null check (octet_length(chunk) between 1 and 524288),
  received_at timestamptz not null default clock_timestamp(),
  primary key (served_date, reader, body_sha256, part),
  check (part between 0 and parts - 1)
);

-- Sanitized: what was asked, what came back (digest, size, parts, status, times, kept headers), which release served it
-- and the date's FORGE issuance as the database saw it at record time. No body, no secret.
create table forge_served_capture.receipts (
  served_date date not null,
  reader text not null check (reader in ('start_chart', 'rso_daily')),
  url text not null check (url ~ '^https://fhfhockey\.com/api/v1/(start-chart|roster-schedule-optimizer/data)\?'),
  outcome text not null check (outcome in ('captured', 'http_error', 'redirect', 'capped', 'timeout', 'transport_error')),
  http_status integer check (http_status between 100 and 599),
  body_sha256 text check (body_sha256 ~ '^[0-9a-f]{64}$'),
  body_bytes integer check (body_bytes between 0 and 4194304),
  body_parts smallint check (body_parts between 0 and 8),
  requested_at timestamptz not null,
  received_at timestamptz,
  response_headers jsonb not null default '{}'::jsonb check (jsonb_typeof(response_headers) = 'object'),
  code_version text not null check (code_version ~ '^[0-9a-f]{40}$'),
  deployment_id text check (length(deployment_id) <= 100),
  issuance jsonb not null check (jsonb_typeof(issuance) = 'array'),
  recorded_at timestamptz not null default clock_timestamp(),
  primary key (served_date, reader),
  check ((outcome = 'captured') = (body_sha256 is not null and body_bytes is not null and body_parts is not null
    and http_status between 200 and 299)),
  check (body_parts is null or body_parts = ceil(body_bytes / 524288.0))
);

-- One row per cron fire: the pg_net request id, so a lost delivery is visible.
create table forge_served_capture.dispatches (
  dispatch_id bigint generated always as identity primary key,
  fired_at timestamptz not null default clock_timestamp(),
  served_date date not null,
  request_id bigint,
  refused text check (refused in ('secret_unavailable', 'transport_unavailable')),
  check ((request_id is null) = (refused is not null))
);

alter table forge_served_capture.body_chunks enable row level security;
alter table forge_served_capture.receipts enable row level security;
alter table forge_served_capture.dispatches enable row level security;
alter table forge_served_capture.body_chunks force row level security;
alter table forge_served_capture.receipts force row level security;
alter table forge_served_capture.dispatches force row level security;
revoke all on forge_served_capture.body_chunks, forge_served_capture.receipts, forge_served_capture.dispatches
  from public, anon, authenticated, service_role;
-- The owner reads and writes through the functions below; forced RLS with owner-only policies keeps every other
-- role out even if a grant is added later by mistake.
create policy owner_only on forge_served_capture.body_chunks using (current_user = 'postgres') with check (current_user = 'postgres');
create policy owner_only on forge_served_capture.receipts using (current_user = 'postgres') with check (current_user = 'postgres');
create policy owner_only on forge_served_capture.dispatches using (current_user = 'postgres') with check (current_user = 'postgres');

-- Insert-only: receipts, body parts and dispatches are never updated or deleted.
create function forge_served_capture.insert_only_v1() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'forge_served_capture.% is insert-only', tg_table_name;
end $$;
create trigger body_chunks_insert_only before update or delete on forge_served_capture.body_chunks
  for each row execute function forge_served_capture.insert_only_v1();
create trigger receipts_insert_only before update or delete on forge_served_capture.receipts
  for each row execute function forge_served_capture.insert_only_v1();
create trigger dispatches_insert_only before update or delete on forge_served_capture.dispatches
  for each row execute function forge_served_capture.insert_only_v1();
create trigger body_chunks_no_truncate before truncate on forge_served_capture.body_chunks
  for each statement execute function forge_served_capture.insert_only_v1();
create trigger receipts_no_truncate before truncate on forge_served_capture.receipts
  for each statement execute function forge_served_capture.insert_only_v1();

create function forge_served_capture.date_ok_v1(p_served_date date) returns boolean
language sql stable set search_path = '' as $$
  select p_served_date is not null
     and p_served_date <= (clock_timestamp() at time zone 'America/New_York')::date
     and p_served_date >= (clock_timestamp() at time zone 'America/New_York')::date - 1;
$$;

-- The route's first door (service_role): one part of one captured body, before its receipt. Returns 'stored',
-- 'present' (the identical part is already stored) or 'duplicate' (a receipt for this date and reader exists, so nothing
-- is written). The base64 text is capped at 699052 characters before it is decoded and the bytes at 524288 after
-- (both 512 KiB and 512 KiB + 1 byte encode to 699052 characters).
create function public.forge_served_capture_chunk_v1(
  p_served_date date, p_reader text, p_body_sha256 text, p_part integer, p_parts integer, p_chunk_b64 text)
returns text language plpgsql security definer set search_path = '' set lock_timeout = '2s' as $$
declare v_chunk bytea; v_existing bytea;
begin
  if not forge_served_capture.date_ok_v1(p_served_date) then raise exception 'forge_served_capture_date_invalid'; end if;
  if p_chunk_b64 is null or length(p_chunk_b64) > 699052 then raise exception 'forge_served_capture_chunk_size_invalid'; end if;
  v_chunk := decode(p_chunk_b64, 'base64');
  if octet_length(v_chunk) not between 1 and 524288 then raise exception 'forge_served_capture_chunk_size_invalid'; end if;
  perform pg_advisory_xact_lock(hashtext('forge_served_capture'), hashtext(p_served_date::text || p_reader));
  if exists (select 1 from forge_served_capture.receipts r where r.served_date = p_served_date and r.reader = p_reader) then
    return 'duplicate';
  end if;
  select c.chunk into v_existing from forge_served_capture.body_chunks c
   where c.served_date = p_served_date and c.reader = p_reader and c.body_sha256 = p_body_sha256 and c.part = p_part;
  if found then
    if v_existing = v_chunk then return 'present'; end if;
    raise exception 'forge_served_capture_chunk_conflict';
  end if;
  insert into forge_served_capture.body_chunks (served_date, reader, body_sha256, part, parts, chunk)
  values (p_served_date, p_reader, p_body_sha256, p_part, p_parts, v_chunk);
  return 'stored';
end $$;

-- The route's second door (service_role): the receipt. For 'captured' it reassembles the stored parts and refuses unless
-- every part 0..p_parts-1 is present with the same part count, the length is p_body_bytes and the SHA-256 matches.
-- Returns 'recorded' or 'duplicate'; a duplicate writes nothing: the first receipt for a date and reader stands.
create function public.forge_served_capture_record_v1(
  p_served_date date, p_reader text, p_url text, p_outcome text, p_http_status integer, p_body_sha256 text,
  p_body_bytes integer, p_body_parts integer, p_requested_at timestamptz, p_received_at timestamptz, p_headers jsonb,
  p_code_version text, p_deployment_id text)
returns text language plpgsql security definer set search_path = '' set lock_timeout = '2s' as $$
declare v_body bytea; v_count integer; v_issuance jsonb;
begin
  if not forge_served_capture.date_ok_v1(p_served_date) then raise exception 'forge_served_capture_date_invalid'; end if;
  perform pg_advisory_xact_lock(hashtext('forge_served_capture'), hashtext(p_served_date::text || p_reader));
  if exists (select 1 from forge_served_capture.receipts r where r.served_date = p_served_date and r.reader = p_reader) then
    return 'duplicate';
  end if;
  if p_outcome = 'captured' then
    if p_body_sha256 is null or p_body_bytes is null or p_body_parts is null then raise exception 'forge_served_capture_body_missing'; end if;
    select count(*), string_agg(c.chunk, ''::bytea order by c.part) into v_count, v_body
      from forge_served_capture.body_chunks c
     where c.served_date = p_served_date and c.reader = p_reader and c.body_sha256 = p_body_sha256
       and c.parts = p_body_parts and c.part < p_body_parts;
    v_body := coalesce(v_body, ''::bytea);
    if v_count <> p_body_parts or octet_length(v_body) <> p_body_bytes then raise exception 'forge_served_capture_body_incomplete'; end if;
    if encode(sha256(v_body), 'hex') <> p_body_sha256 then raise exception 'forge_served_capture_body_digest_mismatch'; end if;
  elsif p_body_sha256 is not null or p_body_bytes is not null or p_body_parts is not null then
    raise exception 'forge_served_capture_body_unexpected';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
           'run_id', f.run_id, 'git_sha', f.git_sha, 'status', f.status, 'created_at', f.created_at,
           'input_snapshots', (select count(*) from public.player_forecast_source_observations o
                                where o.provider = 'forge' and o.dataset_key = 'forge-run-inputs-v1' and o.entity_key = f.run_id::text),
           'game_revisions', (select count(*) from public.forge_game_revisions g where g.run_id = f.run_id))
         order by f.created_at), '[]'::jsonb)
    into v_issuance
    from (select r.run_id, r.git_sha, r.status, r.created_at from public.forge_runs r
           where r.as_of_date = p_served_date order by r.created_at desc limit 20) f;
  insert into forge_served_capture.receipts (served_date, reader, url, outcome, http_status, body_sha256, body_bytes, body_parts,
    requested_at, received_at, response_headers, code_version, deployment_id, issuance)
  values (p_served_date, p_reader, p_url, p_outcome, p_http_status, p_body_sha256, p_body_bytes, p_body_parts,
    p_requested_at, p_received_at, coalesce(p_headers, '{}'::jsonb), p_code_version, p_deployment_id, v_issuance);
  return 'recorded';
end $$;

-- Cron command (owner only): one POST to the production route, Vault cron_secret as Bearer. The secret never leaves
-- the request headers: it is not stored, returned or logged here.
create function forge_served_capture.fire_v1() returns text
language plpgsql set search_path = '' as $$
declare v_secret text; v_request bigint; v_refused text; v_date date := (clock_timestamp() at time zone 'America/New_York')::date;
begin
  select case when count(*) = 1 then min(v.decrypted_secret) end into v_secret from vault.decrypted_secrets v where v.name = 'cron_secret';
  if v_secret is null or v_secret !~ '^[!-~]{16,}$' then
    v_refused := 'secret_unavailable';
  else
    begin
      v_request := net.http_post(url := 'https://fhfhockey.com/api/v1/db/forge-served-capture',
        body := '{}'::jsonb,
        headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_secret),
        timeout_milliseconds := 120000);
    exception when others then
      v_request := null;
    end;
    if v_request is null then v_refused := 'transport_unavailable'; end if;
  end if;
  insert into forge_served_capture.dispatches (served_date, request_id, refused) values (v_date, v_request, v_refused);
  return coalesce(v_refused, 'fired ' || v_request);
end $$;

revoke all on function forge_served_capture.insert_only_v1(), forge_served_capture.fire_v1(), forge_served_capture.date_ok_v1(date)
  from public, anon, authenticated, service_role;
revoke all on function public.forge_served_capture_chunk_v1(date, text, text, integer, integer, text),
  public.forge_served_capture_record_v1(date, text, text, text, integer, text, integer, integer, timestamptz, timestamptz, jsonb, text, text)
  from public, anon, authenticated;
grant execute on function public.forge_served_capture_chunk_v1(date, text, text, integer, integer, text),
  public.forge_served_capture_record_v1(date, text, text, text, integer, text, integer, integer, timestamptz, timestamptz, jsonb, text, text)
  to service_role;

-- 12:45Z daily: after the 12:40Z loader snapshot, before the 13:00Z cron report. Created inactive (see header).
do $$
declare v_job bigint;
begin
  if exists (select 1 from cron.job where jobname = 'forge-served-capture') then raise exception 'forge-served-capture job already exists'; end if;
  v_job := cron.schedule('forge-served-capture', '45 12 * * *', 'select forge_served_capture.fire_v1()');
  perform cron.alter_job(v_job, active := false);
end $$;

commit;

-- Readback (read-only):
--   select to_regnamespace('forge_served_capture') is not null, to_regprocedure('public.forge_served_capture_record_v1(date,text,text,text,integer,text,integer,integer,timestamptz,timestamptz,jsonb,text,text)') is not null,
--          to_regprocedure('public.forge_served_capture_chunk_v1(date,text,text,integer,integer,text)') is not null;
--   select jobname, schedule, active from cron.job where jobname = 'forge-served-capture';   -- expect '45 12 * * *', false
--   select has_function_privilege('service_role', 'forge_served_capture.fire_v1()', 'execute');  -- expect false
--   select has_table_privilege('service_role', 'forge_served_capture.receipts', 'select');      -- expect false
