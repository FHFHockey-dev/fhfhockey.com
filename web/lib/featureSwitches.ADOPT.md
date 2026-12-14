# Adopting a runtime switch

Each switch is a row in `public.feature_switches`, created by `supabase/migrations/20261213120000_feature_switches.sql`. The app reads the row at runtime, so flipping a switch needs no Vercel build.

A missing or malformed row, an error or a 2-second timeout all read as **OFF**.

## 1. Register the key

In `web/lib/featureSwitches.ts`, rename your lane's placeholder in `FEATURE_SWITCHES` (`alias.placeholder`, `wigo.placeholder` or `p6.placeholder`) to the real key, for example `wigo.pilot`.

Keys are lowercase: letters, digits, `.`, `_` and `-`.

## 2. Replace the env switch

`getSwitch` is async and server-only, since it uses the service-role client. Call it on each request, in an API route, `getServerSideProps` or other server code.

It cannot replace a `process.env.X` read inside client components or at module scope. Read the switch on the server and pass the boolean down as a prop.

```ts
// before
const enabled = process.env.WIGO_PILOT_ENABLED === "true";

// after
import { getSwitch } from "lib/featureSwitches";
const { on: enabled, payload } = await getSwitch("wigo.pilot");
```

Remove the env var from the code path entirely. Do not combine `env || switch`, or the build-time switch comes back.

In tests, `vi.mock("lib/featureSwitches")` and return `{ on: true, payload: null }`.

## 3. Flip it with one SQL statement

Run it as the table owner in the Supabase SQL editor. The app's `service_role` can only read the table.

Turn it on:

```sql
insert into public.feature_switches (key, value, updated_by)
values ('wigo.pilot', '{"on": true}', 'TJ')
on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by;
```

Roll back (turn it off):

```sql
update public.feature_switches set value = '{"on": false}', updated_by = 'TJ' where key = 'wigo.pilot';
```

Deleting the row also turns the switch off.

`value` must be a JSON object whose `on` is a boolean, and it may hold up to 4 KB including an optional `"payload"` (for example `{"on": true, "payload": {"cohort": 5}}`). The table rejects anything else, so a typo fails when you flip instead of quietly reading OFF.

`updated_at` sets itself on every update.

## 4. When a flip takes effect

Each warm server instance caches every result, OFF included, for **30 seconds** (`SWITCH_CACHE_TTL_MS`). A flip reaches every instance within about 30 seconds.

Pages that bake the value into ISR or `getStaticProps` output also wait for their `revalidate` window. A rollback is just as fast.
