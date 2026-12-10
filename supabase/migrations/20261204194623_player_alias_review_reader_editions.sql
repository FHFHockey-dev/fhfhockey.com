begin;

create function public.alias_review_projection_original(payload jsonb)
returns text language sql immutable strict parallel safe set search_path='' as $$
  select coalesce(nullif(payload->'provenance'->>'originalTweetId',''),
    substring(payload->>'originalUrl' from '/status/([0-9]+)$'))
$$;
create index tweet_projection_reports_alias_original
  on public.tweet_projection_reports (public.alias_review_projection_original(payload));
create index line_source_captures_alias_original on public.line_source_captures(original_identity);

create table public.line_alias_pp_corroboration (
  id text primary key,
  game_id bigint not null references public.games(id),
  schedule_identity text not null,
  observed_at timestamptz not null,
  payload jsonb not null check (jsonb_typeof(payload) = 'object')
);
create index line_alias_pp_corroboration_game on public.line_alias_pp_corroboration (game_id, observed_at desc);
alter table public.line_alias_pp_corroboration enable row level security;
revoke all on public.line_alias_pp_corroboration from public, anon, authenticated, service_role;
grant select,insert on public.line_alias_pp_corroboration to service_role;
insert into public.player_alias_review_dependencies(table_name, filter_keys)
values ('line_alias_pp_corroboration', '{game_id}');
create trigger immutable_alias_pp_corroboration before update or delete on public.line_alias_pp_corroboration
  for each row execute function public.reject_line_evidence_mutation();
create trigger alias_review_guard_write before insert or update or delete on public.line_alias_pp_corroboration
  for each row execute function public.alias_review_fence_writer();

create table public.player_alias_review_reader_editions (
  correction_id uuid not null references public.player_alias_review_corrections(id),
  surface text not null check (surface in ('news', 'lines')),
  reader_key text not null check (length(reader_key) between 1 and 300),
  "before" jsonb not null check (jsonb_typeof("before") = 'object'),
  "after" jsonb not null check (jsonb_typeof("after") = 'object'),
  created_at timestamptz not null default transaction_timestamp(),
  supersedes_correction_id uuid,
  primary key (correction_id, surface, reader_key),
  foreign key (supersedes_correction_id, surface, reader_key)
    references public.player_alias_review_reader_editions (correction_id, surface, reader_key),
  check (correction_id is distinct from supersedes_correction_id)
);
create index player_alias_review_reader_editions_scope
  on public.player_alias_review_reader_editions (surface, reader_key, created_at, correction_id);
create unique index player_alias_review_reader_editions_compensation
  on public.player_alias_review_reader_editions (supersedes_correction_id, surface, reader_key)
  where supersedes_correction_id is not null;
alter table public.player_alias_review_reader_editions enable row level security;
revoke all on public.player_alias_review_reader_editions from public, anon, authenticated, service_role;
grant select,insert on public.player_alias_review_reader_editions to service_role;
create trigger immutable_alias_reader_edition before update or delete on public.player_alias_review_reader_editions
  for each row execute function public.reject_line_evidence_mutation();
create trigger alias_review_guard_write before insert or update or delete on public.player_alias_review_reader_editions
  for each row execute function public.alias_review_fence_writer();

commit;
