# Rankings edition fixtures

The real `/rankings` page and the real Matrix, Comparison, snapshot, metadata and Trending API handlers, on made-up skaters. Trending only feeds the Comparison panel's opportunity text. It reads the newest game rows, not an edition, and there are none here. An isolated Vite server on 127.0.0.1:3118 (`RANKINGS_EDITION_FIXTURE_PORT` changes it) serves both.

- `db.ts` replaces `lib/supabase/server` with the in-memory stand-in from `lib/rankings/__acceptance__`. Any other Supabase or NHL client import fails.
- `server.mjs` loads no `.env` file, refuses every outgoing request and records it. The spec fails if anything was refused, in the browser or on the server.
- `POST /__fixture` changes the publications: `reset`, `publish`, `withdraw` or `change-during-builds`. Each one also clears the readers' 30-second memories, as if another server answered.

Editions: Dec 19, 20 and 21, 2026 rank Skater 7, 1 and 24 first, so the top row names its edition.
