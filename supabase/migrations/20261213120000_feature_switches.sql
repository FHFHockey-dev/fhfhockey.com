-- Runtime feature switches (TJ, Dec. 13, approval items 119-120).
-- Replaces build-time Vercel env switches: web/lib/featureSwitches.ts reads one row per key at runtime with the
-- service-role client, so a lane turns its feature on or off with one SQL statement and no build.
-- value = {"on": true|false, "payload": <optional small JSON>}. A missing or malformed row reads as OFF.
-- No rows are seeded. service_role may only read; flips run as the table owner (SQL editor), never through the app.
-- No transaction statements, matching the other migrations here.
-- Rollback: drop table public.feature_switches; drop function public.feature_switches_touch();

create table public.feature_switches (
  key text primary key check (key ~ '^[a-z0-9][a-z0-9_.-]{0,79}$'),
  value jsonb not null check (
    jsonb_typeof(value) = 'object'
    and jsonb_typeof(value -> 'on') = 'boolean'
    and pg_catalog.octet_length(value::text) <= 4096
  ),
  updated_at timestamptz not null default pg_catalog.now(),
  updated_by text not null default current_user
);

comment on table public.feature_switches is
  'Runtime feature switches read by web/lib/featureSwitches.ts. Missing row = OFF. See web/lib/featureSwitches.ADOPT.md.';

create function public.feature_switches_touch()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  new.updated_at := pg_catalog.now();
  return new;
end;
$$;

revoke all on function public.feature_switches_touch() from public, anon, authenticated;

create trigger feature_switches_touch
before update on public.feature_switches
for each row execute function public.feature_switches_touch();

alter table public.feature_switches enable row level security;
revoke all on public.feature_switches from public, anon, authenticated, service_role;
grant select on public.feature_switches to service_role;
