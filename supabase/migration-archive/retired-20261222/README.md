# Retired migrations, 2026-12-22

These files must never run. They sit outside `supabase/migrations/` so no tool can offer them. The bytes are unchanged.

| File | SHA-256 | Why |
|---|---|---|
| `20261120143000_blsh_official_pilot_redate_20261121.sql` | `ce14c532f1b9169e52a310e7a3affb29c27b37a00f0bcf08e022de539e7f0f7b` | One-day BLSH pilot date (2026-11-21) that has passed. Never applied. |
| `20261121173000_sync_tweet_review_sources_v1.sql` | `640fc6016d87b00ef7abcdb0826dff0c391b3cfd83e7058a82b66c7801620644` | Superseded by 20261121190000, which is applied. Never applied. |
| `20261207090000_rankings_k1_one_time_rebaseline.sql` | `b203457dfffe5e9975c75bf4dbf0662ac2516e76f627487466f59655e247f002` | Applied 2026-12-10, retired the next day; its ledger row was deleted 2026-12-11T14:04:00Z. |
| `20261212090000_rankings_k1_input_check_rules.sql` | `4b53259ad687f510342905942d21c90575f0802a8a8c8fa6126c18ab9bcdf5e2` | Applied 2026-12-10, retired the next day; its ledger row was deleted 2026-12-11T14:04:00Z. |
