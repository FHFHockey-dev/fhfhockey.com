-- K-113 (b): Rankings readiness through PostgREST. The scheduled route (rankings-daily-publication) calls
-- read_rankings_publication_readiness twice through PostgREST 12.0.2 as service_role, which has no statement_timeout of
-- its own, so the authenticator's 8 s applies. PostgREST hoists a function's statement_timeout into the request's
-- transaction (as b'' does for the pair publish, and v6's wrapper did for this function until A-R7 rolled v6 back),
-- lifting the 8 s for this call only. A direct SQL caller keeps its own limit.
-- Changes only proconfig: {search_path="",TimeZone=UTC} -> {search_path="",TimeZone=UTC,statement_timeout=60s}.
-- Body (prosrc 366ead5c), owner, SECURITY INVOKER and grants unchanged.
ALTER FUNCTION public.read_rankings_publication_readiness(integer, date, date) SET statement_timeout = '60s';
