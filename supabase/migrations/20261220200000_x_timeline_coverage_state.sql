-- x-timeline-poll per-account coverage catch-up state (TJ #256/#261, Dec. 20). DRAFT for review: not applied anywhere
-- except a disposable local PostgreSQL 17. Pairs with the x-timeline-poll X_TIMELINE_CATCHUP_SOURCE_KEYS switch
-- (empty = off); with the switch empty the poller never calls these functions.
-- One service-role-only row per tracked source_key: the last CONFIRMED boundary (exact original/wrapper post ids),
-- an open flag and a fenced lease. The poller (service_role) may only acquire and finish. Rows are created only by
-- the owner-only bootstrap, and a stuck open boundary is replaced only by the owner-only, revision-fenced
-- re-bootstrap, which writes x_timeline_coverage_resets. No provider payload, credential or post text is stored.
-- No transaction statements, matching the other migrations here.
-- Rollback: supabase/tests/x_timeline_coverage_state_rollback.sql

create table public.x_timeline_coverage_state (
  source_key text primary key check (source_key ~ '^[a-z0-9_]{1,64}$'),
  boundary_keys text[] not null
    check (cardinality(boundary_keys) between 1 and 2 and array_to_string(boundary_keys, ',') ~ '^[0-9]{1,25}(,[0-9]{1,25})?$'),
  open boolean not null default true,
  reason text not null check (reason ~ '^[a-z_]{1,64}$'),
  opened_at timestamptz,
  last_confirmed_at timestamptz,
  revision bigint not null default 0 check (revision >= 0),
  lease_token uuid,
  lease_until timestamptz,
  bootstrapped_at timestamptz not null,
  bootstrap_note text not null check (length(bootstrap_note) between 8 and 500),
  updated_at timestamptz not null default clock_timestamp(),
  check ((lease_token is null) = (lease_until is null)),
  check (open or opened_at is null)
);
comment on table public.x_timeline_coverage_state is
  'x-timeline-poll per-account coverage: last confirmed boundary (exact original/wrapper ids), unresolved flag and fenced lease. Service role only.';
alter table public.x_timeline_coverage_state enable row level security;
-- service_role too: the poller uses only the RPCs below (Supabase's default privileges would otherwise grant it DML).
revoke all on table public.x_timeline_coverage_state from public, anon, authenticated, service_role;

create or replace function public.x_timeline_coverage_acquire(p_source_key text, p_ttl_seconds integer default 120)
returns table (status text, token uuid, revision bigint, boundary_keys text[], was_open boolean, previous_reason text,
  lease_until timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.x_timeline_coverage_state%rowtype;
  v_now timestamptz := clock_timestamp();
  v_token uuid := gen_random_uuid();
begin
  if p_ttl_seconds is null or p_ttl_seconds < 1 or p_ttl_seconds > 300 then
    raise exception 'x_timeline_coverage_acquire: ttl out of range' using errcode = '22023';
  end if;
  select * into r from public.x_timeline_coverage_state s where s.source_key = p_source_key for update;
  if not found then
    return query select 'no_state'::text, null::uuid, null::bigint, null::text[], null::boolean, null::text, null::timestamptz;
    return;
  end if;
  if r.lease_token is not null and r.lease_until > v_now then
    return query select 'busy'::text, null::uuid, r.revision, null::text[], r.open, r.reason, r.lease_until;
    return;
  end if;
  update public.x_timeline_coverage_state s
     set revision = s.revision + 1, lease_token = v_token, lease_until = v_now + make_interval(secs => p_ttl_seconds),
         open = true, reason = 'inflight_unproven', opened_at = case when s.open then s.opened_at else v_now end,
         updated_at = v_now
   where s.source_key = p_source_key;
  return query select 'acquired'::text, v_token, r.revision + 1, r.boundary_keys, r.open, r.reason,
    v_now + make_interval(secs => p_ttl_seconds);
end;
$$;

create or replace function public.x_timeline_coverage_finish(p_source_key text, p_token uuid, p_revision bigint,
  p_covered boolean, p_boundary_keys text[], p_reason text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.x_timeline_coverage_state%rowtype;
  v_now timestamptz := clock_timestamp();
  v_reason text := case when p_reason ~ '^[a-z_]{1,64}$' then p_reason else 'unspecified' end;
  v_close boolean;
begin
  select * into r from public.x_timeline_coverage_state s where s.source_key = p_source_key for update;
  if not found or r.lease_token is distinct from p_token or r.revision is distinct from p_revision
     or r.lease_until is null or r.lease_until <= v_now then
    return false; -- stale, foreign or expired owner: coverage state is untouched
  end if;
  v_close := coalesce(p_covered, false) and p_boundary_keys is not null
    and cardinality(p_boundary_keys) between 1 and 2
    and array_to_string(p_boundary_keys, ',') ~ '^[0-9]{1,25}(,[0-9]{1,25})?$';
  if v_close then
    update public.x_timeline_coverage_state s
       set boundary_keys = p_boundary_keys, open = false, reason = v_reason, opened_at = null,
           last_confirmed_at = v_now, lease_token = null, lease_until = null, updated_at = v_now
     where s.source_key = p_source_key;
  else
    -- Unproven or failed attempt: keep the old boundary and the earliest opened_at; release the lease.
    update public.x_timeline_coverage_state s
       set open = true, reason = case when coalesce(p_covered, false) then 'invalid_boundary' else v_reason end,
           lease_token = null, lease_until = null, updated_at = v_now
     where s.source_key = p_source_key;
  end if;
  return true;
end;
$$;

-- Separate, reviewed bootstrap: not executable by the poller's service_role (revoked below). Seeds a starting boundary for an account that has no
-- row, and leaves it OPEN (bootstrap_seeded_unconfirmed): the next poll must still stitch to it before anything is
-- confirmed. It cannot move an existing boundary. Pre-bootstrap history is disclaimed by the note, not claimed.
create or replace function public.x_timeline_coverage_bootstrap(p_source_key text, p_boundary_keys text[], p_note text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_count integer;
begin
  insert into public.x_timeline_coverage_state (source_key, boundary_keys, open, reason, opened_at, bootstrapped_at,
    bootstrap_note, updated_at)
  values (p_source_key, p_boundary_keys, true, 'bootstrap_seeded_unconfirmed', v_now, v_now, p_note, v_now)
  on conflict (source_key) do nothing;
  get diagnostics v_count = row_count;
  return case when v_count = 1 then 'seeded' else 'exists' end;
end;
$$;

revoke all on function public.x_timeline_coverage_acquire(text, integer) from public, anon, authenticated;
revoke all on function public.x_timeline_coverage_finish(text, uuid, bigint, boolean, text[], text) from public, anon, authenticated;
revoke all on function public.x_timeline_coverage_bootstrap(text, text[], text) from public, anon, authenticated, service_role;
grant execute on function public.x_timeline_coverage_acquire(text, integer) to service_role;
grant execute on function public.x_timeline_coverage_finish(text, uuid, bigint, boolean, text[], text) to service_role;
-- Bootstrap is deliberately NOT granted to service_role (the poller's role): only the owner (SQL editor) can seed.

-- Stuck-boundary re-bootstrap (TJ #256): owner-only, fenced, audited. For an OPEN row whose boundary can no longer
-- stitch (e.g. the boundary post was deleted or un-reposted). The operator must quote the revision they reviewed;
-- any acquire since then (revision moved), a live lease, a closed row or a missing row refuses. On success the new
-- reviewed boundary is stored, the row STAYS OPEN (rebootstrap_seeded_unconfirmed: the next poll must still stitch to
-- it), the earliest opened_at is preserved, the revision is bumped (so any outstanding token can never finish) and
-- the lease is cleared. Every change is recorded in x_timeline_coverage_resets. Pre-reset history is disclaimed by the
-- note; nothing is claimed recovered.
create table public.x_timeline_coverage_resets (
  id bigint generated always as identity primary key,
  source_key text not null references public.x_timeline_coverage_state (source_key),
  reset_at timestamptz not null default clock_timestamp(),
  from_revision bigint not null,
  old_boundary_keys text[] not null,
  new_boundary_keys text[] not null,
  old_reason text not null,
  note text not null check (length(note) between 8 and 500)
);
alter table public.x_timeline_coverage_resets enable row level security;
revoke all on table public.x_timeline_coverage_resets from public, anon, authenticated, service_role;
revoke all on sequence public.x_timeline_coverage_resets_id_seq from public, anon, authenticated, service_role;

create or replace function public.x_timeline_coverage_rebootstrap(p_source_key text, p_expected_revision bigint,
  p_boundary_keys text[], p_note text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.x_timeline_coverage_state%rowtype;
  v_now timestamptz := clock_timestamp();
begin
  select * into r from public.x_timeline_coverage_state s where s.source_key = p_source_key for update;
  if not found then return 'no_state'; end if;              -- use the reviewed bootstrap instead
  if r.revision is distinct from p_expected_revision then return 'stale_revision'; end if;
  if r.lease_token is not null and r.lease_until > v_now then return 'leased'; end if;
  if not r.open then return 'not_open'; end if;            -- a confirmed boundary is never replaced
  if p_boundary_keys is not distinct from r.boundary_keys then return 'unchanged'; end if;
  insert into public.x_timeline_coverage_resets (source_key, from_revision, old_boundary_keys, new_boundary_keys, old_reason, note)
  values (p_source_key, r.revision, r.boundary_keys, p_boundary_keys, r.reason, p_note);
  update public.x_timeline_coverage_state s
     set boundary_keys = p_boundary_keys, open = true, reason = 'rebootstrap_seeded_unconfirmed',
         opened_at = coalesce(s.opened_at, v_now), revision = s.revision + 1, lease_token = null, lease_until = null,
         bootstrap_note = p_note, updated_at = v_now
   where s.source_key = p_source_key;
  return 'reset';
end;
$$;
revoke all on function public.x_timeline_coverage_rebootstrap(text, bigint, text[], text) from public, anon, authenticated, service_role;
