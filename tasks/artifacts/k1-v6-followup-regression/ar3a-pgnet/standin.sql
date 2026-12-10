-- pg_net, Vault and pg_cron stand-ins for ar3a-test.sh (K-66). Local fixture only. Shapes follow pg_net 0.x
-- (net.http_request_queue, net._http_response, net.http_get/http_post returning the queue id), Supabase Vault
-- (vault.decrypted_secrets name/decrypted_secret) and pg_cron (cron.job, cron.job_run_details).
create schema net; create schema vault; create schema cron;
create table net.http_request_queue (id bigserial primary key, method text not null, url text not null,
  headers jsonb not null, body bytea, timeout_milliseconds integer not null);
create table net._http_response (id bigint primary key, status_code integer, content_type text, headers jsonb,
  content text, timed_out boolean, error_msg text, created timestamptz not null default now());
create function net.http_get(url text, params jsonb default '{}'::jsonb, headers jsonb default '{}'::jsonb,
  timeout_milliseconds integer default 5000) returns bigint language sql as $$
  insert into net.http_request_queue (method, url, headers, timeout_milliseconds)
  values ('GET', url, headers, timeout_milliseconds) returning id $$;
create function net.http_post(url text, body jsonb default '{}'::jsonb, params jsonb default '{}'::jsonb,
  headers jsonb default '{}'::jsonb, timeout_milliseconds integer default 5000) returns bigint language sql as $$
  insert into net.http_request_queue (method, url, headers, body, timeout_milliseconds)
  values ('POST', url, headers, convert_to(body::text, 'UTF8'), timeout_milliseconds) returning id $$;
create table vault.secrets (name text, secret text);
create view vault.decrypted_secrets as select name, secret as decrypted_secret from vault.secrets;
create table cron.job (jobid bigserial primary key, jobname text, schedule text, command text, active boolean default true);
create table cron.job_run_details (jobid bigint, status text, start_time timestamptz, end_time timestamptz);
create table public.cron_job_audit (job_name text not null, run_time timestamptz default now() not null,
  status text not null, rows_affected integer, details jsonb);
-- forge-live's request table (20261119230000), reduced to the columns the facts read uses.
create schema forge_pregame_capture;
create table forge_pregame_capture.live_requests (game_id bigint not null, stage text not null, jobid bigint,
  request_id bigint not null, fired_at timestamptz not null default clock_timestamp(), primary key (game_id, stage));
-- A role with no Vault access: the facts read must run as it unchanged.
create role k1_facts_probe nologin;
grant usage on schema net, cron, forge_pregame_capture to k1_facts_probe;
grant select on all tables in schema net, cron, forge_pregame_capture to k1_facts_probe;
grant select on public.cron_job_audit to k1_facts_probe;
