begin;

-- The public server can verify a stored machine suggestion without accepting client-provided hashes.
create view public.matched_goalie_lineup_news_suggestions_v1 with (security_invoker=true) as
select r.id as review_id, r.updated_at as review_updated_at
from public.tweet_pattern_review_items r
join public.news_automation_suggestions s on s.review_id=r.id
where r.review_status='pending' and r.metadata->>'goalieNewsReviewCustody'='source_only'
  and s.assignments_sha=sha256(convert_to(jsonb_build_array(r.review_assignments,r.selected_highlights)::text,'UTF8'));

revoke all on public.matched_goalie_lineup_news_suggestions_v1 from public,anon,authenticated,service_role;
grant select on public.matched_goalie_lineup_news_suggestions_v1 to service_role;
commit;
