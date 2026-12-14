-- b′ for the P6 natural-cycle capture (S-85). Page 0 calls this function through PostgREST 12.0.2, which hoists a
-- function's statement_timeout into the request's transaction, lifting the authenticator's 8 s for this call only.
-- Changes only proconfig: {search_path=pg_catalog} -> {search_path=pg_catalog,statement_timeout=30s}. Body (prosrc b481c7f5), owner, SECURITY DEFINER and grants unchanged.
ALTER FUNCTION public.capture_sustainability_score_cycle(date, integer, text) SET statement_timeout = '30s';
