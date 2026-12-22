
revoke insert, update, delete, truncate, references, trigger
  on table public."PROJECTIONS_20262027_ESPN_SKATERS"
  from anon, authenticated;
revoke insert, update, delete, truncate, references, trigger
  on table public."PROJECTIONS_20262027_ESPN_GOALIES"
  from anon, authenticated;
grant select
  on table public."PROJECTIONS_20262027_ESPN_SKATERS",
           public."PROJECTIONS_20262027_ESPN_GOALIES"
  to anon, authenticated;
