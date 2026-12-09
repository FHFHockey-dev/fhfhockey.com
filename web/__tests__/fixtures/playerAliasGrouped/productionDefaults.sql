-- Production's function default (20261020224500, last statement) for the role that loads the alias files here.
-- Since Oct 30 a new function in production is executable only by its owner and the roles granted explicitly. The
-- fixture loads the alias migrations after this file, so a function they create without its own grant fails for
-- service_role here as it did in production (alias_review_projection_original, Dec 6-8: 42501 on every Lines
-- projection insert until 20261208153500).
alter default privileges revoke execute on functions from public;
