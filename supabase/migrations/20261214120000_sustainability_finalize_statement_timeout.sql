-- D15 fix A: finalize runs under PostgREST's authenticator 8 s statement_timeout (service_role has none).
-- PostgREST 12.0.2 hoists a function's statement_timeout into the request transaction (K1; b' S-85).
-- Changes only proconfig: {search_path=pg_catalog} -> {search_path=pg_catalog,statement_timeout=120s}.
ALTER FUNCTION public.finalize_sustainability_score_cycle(date, uuid) SET statement_timeout = '120s';
