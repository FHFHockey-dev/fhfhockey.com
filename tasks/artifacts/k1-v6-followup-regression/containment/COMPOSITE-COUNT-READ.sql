-- K1 composite count (K-78). ONE read-only statement, 30 s; TJ's yes ("Yes, run the count Thursday"); once.
-- Returns one row: result (json text), result_md5 (md5 of that exact text) and result_bytes. Counts only, no values:
-- for each snapshot_date after 2026-11-19, the rows in skater_composite_ratings, how many are 2026-27 rows in the shape
-- staging writes (5v5, season window 0, all_skaters), and whether a complete composite marker exists for that date.
-- Save the row byte-exact and judge it with check_composite_count.py.
begin transaction isolation level repeatable read read only;
set local statement_timeout = '30s';
set local lock_timeout = '5s';
select p.payload::text as result, md5(p.payload::text) as result_md5, octet_length(p.payload::text) as result_bytes from (
  select json_build_object(
    'form', 'K1-COMPOSITE-COUNT',
    'checked_at', clock_timestamp(),
    'ro', current_setting('transaction_read_only'),
    'iso', current_setting('transaction_isolation'),
    'run_as', current_user,
    'after', '2026-11-19',
    'max_snapshot_date', (select max(c.snapshot_date) from public.skater_composite_ratings c),
    'total_rows_after', (select count(*) from public.skater_composite_ratings c where c.snapshot_date > date '2026-11-19'),
    'served_cutoff', public.latest_ranking_publication_cutoff(20262027),
    'dates', coalesce((select json_agg(json_build_object(
        'date', d.snapshot_date, 'rows', d.n, 'staged_shape_rows', d.staged,
        'complete_marker', exists (select 1 from public.ranking_publications r
           where r.surface = 'skater_composite_ratings' and r.season_id = 20262027 and r.snapshot_date = d.snapshot_date
             and r.strength_state = '5v5' and r.window_type = 'season' and r.window_size = 0 and r.status = 'complete'))
        order by d.snapshot_date)
      from (select c.snapshot_date, count(*) as n,
              count(*) filter (where c.season_id = 20262027 and c.strength_state = '5v5' and c.window_type = 'season'
                and c.window_size = 0 and c.peer_group_type = 'all_skaters') as staged
            from public.skater_composite_ratings c where c.snapshot_date > date '2026-11-19'
            group by c.snapshot_date) d), '[]'::json)
  ) as payload
) p;
