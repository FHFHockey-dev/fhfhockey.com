import { z } from "zod";

const FANTRAX_BASE_URL = "https://www.fantrax.com/fxea/general";
const RETRYABLE_STATUSES = new Set([429, 502, 503, 504]);
const MAX_INLINE_RETRY_DELAY_MS = 30_000;
// Fantrax API v1.8 rejects a request without a User-Agent at its edge (HTTP 403, error 1010).
const FANTRAX_USER_AGENT = "FHFHockey/1.0 (+https://fhfhockey.com)";

/** The Fantrax-issued API key, when one is configured. v1.8 requires it on every call; FHFH holds none yet. */
export function fantraxApiKey(env: Readonly<Record<string, string | undefined>> = process.env) {
  return env.FANTRAX_API_KEY?.trim() || null;
}

const leaguesResponseSchema = z.union([
  z.record(z.unknown()),
  z.array(z.unknown()),
]);

const positionConstraintsSchema = z.union([
  z.record(z.unknown()),
  z.array(z.unknown()),
]);

const leagueInfoResponseSchema = z
  .object({
    leagueName: z.string().min(1),
    rosterInfo: z
      .object({ positionConstraints: positionConstraintsSchema })
      .passthrough(),
    scoringSystem: z
      .object({
        type: z.unknown().refine((value) => value != null),
        scoringCategorySettings: z.array(z.unknown()),
      })
      .passthrough(),
    teamInfo: z.record(z.unknown()),
    draftSettings: z.record(z.unknown()).optional().default({}),
    draftType: z.unknown().optional(),
  })
  .passthrough();

const draftResultsResponseSchema = z.object({
  draftState: z.string(),
  draftType: z.string(),
  draftOrder: z.array(z.string()),
  draftPicks: z.array(z.unknown()),
}).passthrough();

const playerIdsResponseSchema = z.record(z.object({
  name: z.string(),
  fantraxId: z.string(),
  team: z.string().optional(),
  position: z.string(),
}).passthrough());

// getTeamRosters' fields are not documented (v1.8 says only "statuses, positions"); the shape is checked in rosterRead.ts.
const teamRostersResponseSchema = z.object({ rosters: z.record(z.unknown()) }).passthrough();

const adpResponseSchema = z.array(z.object({
  id: z.string(), name: z.string(), pos: z.string(), ADP: z.number().finite().nullable(),
}).passthrough());

export type FantraxPlayerInfo = z.infer<typeof playerIdsResponseSchema>[string];
export type FantraxAdpRow = z.infer<typeof adpResponseSchema>[number];

export type FantraxEndpoint = "getLeagues" | "getLeagueInfo" | "getDraftResults" | "getPlayerIds" | "getAdp" | "getTeamRosters";

/** Where a response failed its schema: the endpoint, the first issue's path and its zod code. Never a payload value. */
export type FantraxSchemaIssue = { endpoint: FantraxEndpoint; issuePath: string; issueCode: string };

// Field names our schemas declare. Any other path segment is a response key (a team or player ID), shown as "*".
const SCHEMA_FIELD_NAMES = new Set([
  "leagueName", "rosterInfo", "positionConstraints", "scoringSystem", "type", "scoringCategorySettings", "teamInfo",
  "draftSettings", "draftType", "draftState", "draftOrder", "draftPicks", "name", "fantraxId", "team", "position",
  "rosters", "id", "pos", "ADP",
]);

function schemaIssue(endpoint: FantraxEndpoint, issue: z.ZodIssue | undefined): FantraxSchemaIssue {
  const issuePath = (issue?.path ?? []).slice(0, 8)
    .map((segment) => typeof segment === "number" ? `[${segment}]` : SCHEMA_FIELD_NAMES.has(segment) ? segment : "*")
    .join(".");
  return { endpoint, issuePath: issuePath || "(root)", issueCode: issue?.code ?? "unknown" };
}

export class FantraxApiError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly statusCode: number,
    public readonly retryAfterSeconds: number | null = null,
    public readonly schemaIssue: FantraxSchemaIssue | null = null,
  ) {
    super(message);
    this.name = "FantraxApiError";
  }
}

type FetchLike = typeof fetch;

function retryAfterSeconds(response: Response): number | null {
  const raw = response.headers.get("retry-after");
  if (!raw) return null;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds);
  const date = Date.parse(raw);
  if (!Number.isFinite(date)) return null;
  return Math.max(0, Math.ceil((date - Date.now()) / 1000));
}

function wait(ms: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, ms));
}

function logRequest(args: {
  endpoint: FantraxEndpoint;
  status: number | "network";
  durationMs: number;
  errorCode: string | null;
}) {
  const entry = JSON.stringify({ event: "fantrax_request", ...args });
  if (args.errorCode) {
    console.warn(entry);
  } else {
    console.info(entry);
  }
}

// A league-info body with no league field but a top-level error key is Fantrax refusing the request (as a keyless call
// does: HTTP 200 with `{ error: { … } }`), not a new league shape. Anything with a league field, and anything without
// an error key, still goes through the strict schema below. No provider text is kept.
const LEAGUE_INFO_FIELDS = ["leagueName", "rosterInfo", "scoringSystem", "teamInfo"];
const REFUSAL_FIELDS = ["error", "errors", "errorCode", "errorMessage"];

function isLeagueInfoRefusal(payload: unknown) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return false;
  const keys = Object.keys(payload);
  return !keys.some((key) => LEAGUE_INFO_FIELDS.includes(key)) && keys.some((key) => REFUSAL_FIELDS.includes(key));
}

function parseResponse(endpoint: FantraxEndpoint, payload: unknown): unknown {
  if (endpoint === "getLeagueInfo" && isLeagueInfoRefusal(payload)) {
    throw new FantraxApiError("Fantrax refused the league request.", "FANTRAX_PROVIDER_REFUSED", 502, null,
      { endpoint, issuePath: "(envelope)", issueCode: "provider_refused" });
  }
  const parsed =
    endpoint === "getLeagues"
      ? leaguesResponseSchema.safeParse(payload)
      : endpoint === "getLeagueInfo"
        ? leagueInfoResponseSchema.safeParse(payload)
        : endpoint === "getDraftResults"
          ? draftResultsResponseSchema.safeParse(payload)
          : endpoint === "getAdp"
            ? adpResponseSchema.safeParse(payload)
            : endpoint === "getTeamRosters"
              ? teamRostersResponseSchema.safeParse(payload)
              : playerIdsResponseSchema.safeParse(payload);
  if (!parsed.success) {
    throw new FantraxApiError(
      "Fantrax returned an unsupported response shape.",
      "FANTRAX_SCHEMA_MISMATCH",
      502,
      null,
      schemaIssue(endpoint, parsed.error.issues[0]),
    );
  }
  return parsed.data;
}

export async function fantraxGet(
  endpoint: FantraxEndpoint,
  params: Record<string, string | number | boolean>,
  options: {
    fetchImpl?: FetchLike;
    timeoutMs?: number;
    maxAttempts?: number;
    sleep?: (ms: number) => Promise<void>;
    apiKey?: string | null;
  } = {},
) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const apiKey = options.apiKey === undefined ? fantraxApiKey() : options.apiKey;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const maxAttempts = options.maxAttempts ?? 3;
  const sleep = options.sleep ?? wait;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    const startedAt = Date.now();
    let upstreamStatus: number | "network" = "network";
    try {
      const url = new URL(`${FANTRAX_BASE_URL}/${endpoint}`);
      // With a key, parameters travel in a JSON POST body (documented as equivalent), so the key never sits in a URL.
      if (!apiKey) Object.entries(params).forEach(([key, value]) =>
        url.searchParams.set(key, String(value)),
      );
      const response = await fetchImpl(url, apiKey ? {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json", "user-agent": FANTRAX_USER_AGENT },
        body: JSON.stringify({ ...params, apiKey }),
        signal: controller.signal,
      } : {
        method: "GET",
        headers: { accept: "application/json", "user-agent": FANTRAX_USER_AGENT },
        signal: controller.signal,
      });
      upstreamStatus = response.status;
      const retryAfter = retryAfterSeconds(response);
      if (!response.ok) {
        if (RETRYABLE_STATUSES.has(response.status) && attempt < maxAttempts) {
          if (
            retryAfter != null &&
            retryAfter * 1000 > MAX_INLINE_RETRY_DELAY_MS
          ) {
            throw new FantraxApiError(
              response.status === 429
                ? "Fantrax is rate limiting requests."
                : "Fantrax request failed.",
              response.status === 429
                ? "FANTRAX_RATE_LIMITED"
                : "FANTRAX_HTTP_ERROR",
              response.status === 429 ? 429 : 502,
              retryAfter,
            );
          }
          logRequest({
            endpoint,
            status: response.status,
            durationMs: Date.now() - startedAt,
            errorCode:
              response.status === 429
                ? "FANTRAX_RATE_LIMITED"
                : "FANTRAX_HTTP_RETRY",
          });
          const delay =
            retryAfter == null
              ? 500 * 2 ** (attempt - 1) + Math.floor(Math.random() * 200)
              : retryAfter * 1000;
          await sleep(delay);
          continue;
        }
        throw new FantraxApiError(
          response.status === 429
            ? "Fantrax is rate limiting requests."
            : "Fantrax request failed.",
          response.status === 429 ? "FANTRAX_RATE_LIMITED" : "FANTRAX_HTTP_ERROR",
          response.status === 429 ? 429 : 502,
          retryAfter,
        );
      }
      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw new FantraxApiError(
          "Fantrax returned invalid JSON.",
          "FANTRAX_INVALID_JSON",
          502,
        );
      }
      const parsed = parseResponse(endpoint, payload);
      logRequest({
        endpoint,
        status: response.status,
        durationMs: Date.now() - startedAt,
        errorCode: null,
      });
      return parsed;
    } catch (error) {
      if (error instanceof FantraxApiError) {
        logRequest({
          endpoint,
          status: upstreamStatus,
          durationMs: Date.now() - startedAt,
          errorCode: error.code,
        });
        throw error;
      }
      if (attempt < maxAttempts) {
        logRequest({
          endpoint,
          status: "network",
          durationMs: Date.now() - startedAt,
          errorCode:
            error instanceof Error && error.name === "AbortError"
              ? "FANTRAX_TIMEOUT"
              : "FANTRAX_NETWORK_RETRY",
        });
        await sleep(500 * 2 ** (attempt - 1) + Math.floor(Math.random() * 200));
        continue;
      }
      const mapped = new FantraxApiError(
        error instanceof Error && error.name === "AbortError"
          ? "Fantrax request timed out."
          : "Fantrax could not be reached.",
        error instanceof Error && error.name === "AbortError"
          ? "FANTRAX_TIMEOUT"
          : "FANTRAX_NETWORK_ERROR",
        502,
      );
      logRequest({
        endpoint,
        status: "network",
        durationMs: Date.now() - startedAt,
        errorCode: mapped.code,
      });
      throw mapped;
    } finally {
      clearTimeout(timeout);
    }
  }
  throw new FantraxApiError(
    "Fantrax request failed.",
    "FANTRAX_REQUEST_FAILED",
    502,
  );
}

export function getFantraxLeagues(secretId: string, options?: Parameters<typeof fantraxGet>[2]) {
  return fantraxGet("getLeagues", { userSecretId: secretId }, options);
}

export function getFantraxLeagueInfo(
  leagueId: string,
  options?: Parameters<typeof fantraxGet>[2],
  query: { excludePlayerInfo?: boolean } = {},
) {
  return fantraxGet("getLeagueInfo", { leagueId, ...(query.excludePlayerInfo ? { excludePlayerInfo: true } : {}) }, options);
}

/** All teams' rosters for one lineup period. `period` is required here: Fantrax's default (the upcoming/current period,
 * which changes over once the period's last game starts) is never used silently. */
export function getFantraxTeamRosters(
  leagueId: string,
  period: number,
  options?: Parameters<typeof fantraxGet>[2],
) {
  return fantraxGet("getTeamRosters", { leagueId, period }, options);
}

export function getFantraxDraftResults(
  leagueId: string,
  options?: Parameters<typeof fantraxGet>[2],
) {
  return fantraxGet("getDraftResults", { leagueId }, options);
}

export function getFantraxPlayerIds(options?: Parameters<typeof fantraxGet>[2]): Promise<Record<string, FantraxPlayerInfo>> {
  return fantraxGet("getPlayerIds", { sport: "NHL" }, options) as Promise<Record<string, FantraxPlayerInfo>>;
}

export function getFantraxAdp(options?: Parameters<typeof fantraxGet>[2]): Promise<FantraxAdpRow[]> {
  return fantraxGet("getAdp", { sport: "NHL", limit: 1000 }, options) as Promise<FantraxAdpRow[]>;
}
