// WiGO pilot database access through the Supabase Data API (W-4 delta a).
// Production may not get new LOGIN roles (pgsodium mask_role finding, Nov 19), so both pilot roles are NOLOGIN and
// reached only through PostgREST with a pre-minted role JWT, as in pages/api/v1/db/forge-sandbox-run.ts. No signing
// secret is read here: the operator mints each token offline and the Data API verifies its signature.

export const PILOT_API_SCHEMA = "wigo_pilot";

const modes = {
  control: { role: "wigo_pilot_control", env: "WIGO_PILOT_CONTROL_TOKEN" },
  reader: { role: "wigo_pilot_reader", env: "WIGO_PILOT_READER_TOKEN" },
} as const;
export type PilotMode = keyof typeof modes;
export type PilotApi = { url: string; key: string; token: string };

/** Base URL, public API key and this mode's pre-minted token. The token must claim exactly this mode's role and be
 * unexpired with at most 12 h left; anything else returns null so the caller fails closed before any request. */
export function pilotApi(mode: PilotMode): PilotApi | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim().replace(/\/+$/, "");
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLIC_KEY?.trim();
  const token = process.env[modes[mode].env]?.trim();
  if (!url || !key || !token || !/^(https:\/\/[a-z0-9.-]+|http:\/\/127\.0\.0\.1:\d{2,5})$/.test(url)) return null;
  const parts = token.split(".");
  if (parts.length !== 3 || parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part))) return null;
  try {
    const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as { role?: unknown; exp?: unknown };
    const now = Date.now() / 1000;
    if (claims.role !== modes[mode].role || typeof claims.exp !== "number" ||
        claims.exp <= now + 300 || claims.exp > now + 43_200) return null;
  } catch {
    return null;
  }
  return { url, key, token };
}

export class PilotApiConfigurationError extends Error {
  constructor() { super("Pilot Data API configuration is unavailable"); this.name = "PilotApiConfigurationError"; }
}

/** One POST to an exposed wigo_pilot function: every pilot RPC writes (claim, permit, entered mark, receipt).
 * Returns the raw response text so the caller can size-check it before parsing. */
export async function pilotRpc(mode: PilotMode, fn: string, args: Record<string, unknown>, signal: AbortSignal) {
  const api = pilotApi(mode);
  if (!api) throw new PilotApiConfigurationError();
  if (!/^[a-z_]{1,63}$/.test(fn)) throw new Error("Invalid pilot function name");
  const response = await fetch(`${api.url}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: {
      apikey: api.key, authorization: `Bearer ${api.token}`, "content-type": "application/json",
      accept: "application/json", "content-profile": PILOT_API_SCHEMA, "accept-profile": PILOT_API_SCHEMA,
    },
    body: JSON.stringify(args), signal, redirect: "error", cache: "no-store",
  });
  const raw = await response.text();
  return { status: response.status, raw, bytes: Buffer.byteLength(raw, "utf8") };
}
