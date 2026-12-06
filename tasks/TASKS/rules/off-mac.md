# Off-mac

Set by TJ, 2026-12-04.

For FHFH jobs that need to run with TJ's Mac off, the default is **Supabase Cron sending an authenticated HTTP request directly to a Next.js API endpoint deployed as a Vercel Function.**

- Use **GET** for read-only work.
- Use **POST** for jobs that write or claim work.

This is an architecture default, not production authorization. Creating or changing a schedule, deploying, moving credentials, or running a hosted trial still needs TJ's explicit approval for that action. Propose a different runner, such as a dedicated host or a paid runner, only with a stated reason the default cannot work.
