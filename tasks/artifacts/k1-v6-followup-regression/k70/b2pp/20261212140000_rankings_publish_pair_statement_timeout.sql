-- b'' (K-70) for the Rankings pair publish. E2 and the daily dispatch call publish_ranking_pair through PostgREST
-- 12.0.2 as service_role, which has no statement_timeout of its own, so the authenticator's 8 s applies. PostgREST
-- hoists a function's statement_timeout into the request's transaction (b', and v6's two read_* wrappers, rely on the
-- same), lifting the 8 s for this call only. A direct SQL caller keeps its own limit.
-- Changes only proconfig: {search_path=""} -> {search_path="",statement_timeout=60s}. Body (prosrc cc750a34), owner,
-- SECURITY INVOKER and grants unchanged.
ALTER FUNCTION public.publish_ranking_pair(uuid, integer, date) SET statement_timeout = '60s';
