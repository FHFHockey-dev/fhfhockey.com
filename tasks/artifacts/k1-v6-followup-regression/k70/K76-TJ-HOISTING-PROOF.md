# TJ sheet: the production hoisting proof (K-76), Thursday after 3.12 VERIFIED

**What it proves:** whether production's API (PostgREST 12.0.2, the same path E2 uses) gives a function its own `statement_timeout` (60 s) instead of the API's 8 s. b″ for Saturday's publish relies on that.

**What it does:** one read-only request from your terminal with your own key. It changes nothing. The key never appears on screen, in a file or in shell history, and no agent sees it.

## What TJ approved (items 16 and 18 in `chef/thu-batch-20261209/TJ-APPROVAL.md`)

- **Call A** (item 16, "Yes, swap it"): `read_k1_rebaseline_input_check {"p_cutoff":"2026-12-11"}`, once, **only if the timing probe shows 12 s or more**.
- **Call B** (item 18, "Yes, as a backup"): readiness over Nov 25 → Dec 9, once, **only if the probe is under 12 s, or Call A answers in under 8.5 s**.
- Item 14's first call (readiness Nov 19 → Dec 9) is withdrawn: it answers `invalid_scope` in milliseconds and proves nothing.
- Both calls are read only (STABLE) and granted to service_role only. At most one of each.

## When

- After **3.12 VERIFIED**, and after the timing probe (approval 1b) has given its `input_check_ms`.
- Outside 13:40–13:52Z.

**Which call goes first depends on the probe:**
- **Probe `input_check_ms` ≥ 12,000:** run **Call A**. It runs the same computation as the probe, so it takes about the probe's time, safely past 8 s.
- **Probe under 12,000:** skip Call A (it could finish under 8 s and prove nothing). Run **Call B**.
- **Call A answers 200 in under 8.5 s:** run **Call B** once.

## The commands (zsh or bash)

**1. Load the key without showing it.** Paste the service-role key and press Return; nothing echoes:

```bash
read -rs FHFH_KEY
```

**2. Set the project URL** (not secret; replace the placeholder):

```bash
FHFH_URL='https://<project-ref>.supabase.co'
```

**3a. Call A, the input check at D\* = Dec 11:**

```bash
curl -sS -o /tmp/fhfh-hoist.json -w 'status=%{http_code} seconds=%{time_total}\n' --max-time 90 -X POST "$FHFH_URL/rest/v1/rpc/read_k1_rebaseline_input_check" -H @<(printf 'apikey: %s\nAuthorization: Bearer %s\nContent-Type: application/json\n' "$FHFH_KEY" "$FHFH_KEY") --data '{"p_cutoff":"2026-12-11"}'
```

**3b. Call B, readiness over a valid 14-day span** (it computes in full; its production time hasn't been measured):

```bash
curl -sS -o /tmp/fhfh-hoist.json -w 'status=%{http_code} seconds=%{time_total}\n' --max-time 90 -X POST "$FHFH_URL/rest/v1/rpc/read_rankings_publication_readiness" -H @<(printf 'apikey: %s\nAuthorization: Bearer %s\nContent-Type: application/json\n' "$FHFH_KEY" "$FHFH_KEY") --data '{"p_season":20262027,"p_last_served":"2026-11-25","p_cutoff":"2026-12-09"}'
```

**4. After each call: print only the error code (no body), then delete the body:**

```bash
python3 -I -c 'import json; b=json.load(open("/tmp/fhfh-hoist.json")); print("code=" + str(b.get("code")) if isinstance(b, dict) and "code" in b else "code=none")'; rm -f /tmp/fhfh-hoist.json
```

**5. When you're done:**

```bash
unset FHFH_KEY
```

**Why the key stays private:**
- `printf` is built into the shell, so the key never shows in the process list.
- `<( … )` hands it to curl as a header file that exists only in memory.
- Only the status, the seconds and the error code are printed.

## What each result means

| What you see | Meaning | Next |
|---|---|---|
| `status=200`, seconds **≥ 8.5** | **Hoisted.** The function ran past the API's 8 s and finished. b″ will work for the publish | Done. No further call |
| `status=200`, seconds **under 8.5** | **Inconclusive:** it finished before 8 s could matter | After Call A, run Call B once. After Call B: stop. There's no free proof before Saturday, and Saturday relies on the offline proof |
| `status=500 code=57014`, seconds **7.5–9.5** | **Not hoisted.** The API's 8 s cancelled it | **STOP.** Tell Chef. b″ won't lift the publish's limit, so Saturday's A-R5 needs rework first |
| `status=500 code=57014`, seconds **about 60** | **Hoisted** (it ran past 8 s), but the computation took over 60 s | Tell Chef: that's a Saturday timing problem, not a hoisting one |
| `status=401` or `403` | The key or URL was rejected; nothing ran | Don't retry. Tell Chef |
| `status=404`, or `code=PGRST202` | The function isn't visible to the API (v6 not applied, or its cache not reloaded) | Don't retry. Tell Chef |
| Anything else, or a curl error | Unknown | Don't retry. Paste it to Chef |

## What to paste back to Chef

One line per call, and nothing else. The body is deleted and never pasted:

```
Call A  status=200 seconds=14.21 code=none  at 15:02 local
```

**Why these calls cost no write:**
- Both functions are STABLE (read only).
- Call A only computes the input-check verdict; it doesn't record a snapshot. Only A-R4's REC form writes.
- Call B computes a readiness verdict for a span nothing will publish. Neither leaves a row anywhere.
