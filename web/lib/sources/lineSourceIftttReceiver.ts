import { timingSafeEqual } from "crypto";
import moment from "moment-timezone";
import type { NextApiRequest, NextApiResponse } from "next";

import supabase from "lib/supabase/server";
import { starterBoardFlags } from "lib/projections/starterBoardFlags";
import { retainIftttRawReceipt } from "./iftttReceiptRetention";
import { iftttIntakeConfiguration, iftttIntakePilotConfigured } from "./iftttIntakePolicy";
import { IftttIntakeOutcomeUnknown } from "./iftttRpcDeadline";

type LineSourceIftttReceiverConfig = {
  sourceGroup: string;
  sourceKey: string;
  sourceAccount: string;
  enforceSourceAccount?: boolean;
  secretEnvVar: string;
  processorPath?: string;
  eventTable?: "lines_ccc_ifttt_events" | "line_source_ifttt_events";
};

type ResponseBody =
  | {
      success: true;
      sourceKey: string;
      tweetId: string | null;
      processingStatus: "pending" | "processed_attempted" | "held_for_review" | "ignored_provider_fxtwitter";
      receipt?: Awaited<ReturnType<typeof retainIftttRawReceipt>>;
      processor?: {
        success: boolean;
        status: number | null;
        skipped?: boolean;
        error?: string;
      };
    }
  | {
      success: false;
      error: string;
      outcome?: "unknown";
    };

export function getSecretFromRequest(req: NextApiRequest): string {
  const headerSecret = req.headers["x-fhfh-ifttt-secret"];
  if (typeof headerSecret === "string") return headerSecret;
  const querySecret = req.query.secret;
  if (typeof querySecret === "string") return querySecret;
  return "";
}

/** A route's own secret wins; routes without one use the secret shared across IFTTT applets. */
export function resolveIftttWebhookSecret(secretEnvVar: string): string | null {
  return process.env[secretEnvVar] || process.env.X_FHFH_IFTTT_SECRET || null;
}

export function secretsMatch(received: string, expected: string): boolean {
  const encoder = new TextEncoder();
  const receivedBuffer = encoder.encode(received);
  const expectedBuffer = encoder.encode(expected);
  return (
    receivedBuffer.length === expectedBuffer.length &&
    timingSafeEqual(receivedBuffer, expectedBuffer)
  );
}

export function getBodyValue(body: unknown, keys: string[]): string | null {
  if (!body || typeof body !== "object") return null;
  const record = body as Record<string, unknown>;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  return null;
}

export function extractTweetId(value: string | null): string | null {
  if (!value) return null;
  return value.match(/\/status(?:es)?\/(\d+)/i)?.[1] ?? null;
}

export function parseIftttDateToIso(value: string | null): string | null {
  if (!value) return null;

  const iftttDate = moment.tz(
    value,
    "MMMM D, YYYY [at] hh:mmA",
    true,
    "America/New_York",
  );
  if (iftttDate.isValid()) return iftttDate.toISOString();

  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function parseBooleanQueryFlag(value: string | string[] | undefined): boolean {
  const rawValue = Array.isArray(value) ? value[0] : value;
  return rawValue === "1" || rawValue === "true" || rawValue === "yes";
}

function getBaseUrl(): string {
  const configuredUrl =
    process.env.STARTER_BOARD_WORKER_ORIGIN ?? process.env.NEXT_PUBLIC_SITE_URL ?? process.env.SITE_URL;
  const url = new URL(configuredUrl ?? (process.env.NODE_ENV !== "production" ? "http://localhost:3000" : ""));
  if (url.username || url.password || (url.protocol !== "https:" &&
    !(process.env.NODE_ENV !== "production" && ["localhost", "127.0.0.1"].includes(url.hostname)))) {
    throw new Error("A trusted processor origin is required");
  }
  return url.origin;
}

async function processStoredTweetEvent(args: {
  config: LineSourceIftttReceiverConfig;
  tweetId: string;
}): Promise<{
  success: boolean;
  status: number | null;
  skipped?: boolean;
  error?: string;
}> {
  if (!args.config.processorPath) {
    return {
      success: false,
      status: null,
      skipped: true,
      error: "No processor route is configured for this source yet",
    };
  }

  const params = new URLSearchParams({
    limit: "1",
    reprocess: "false",
    tweetId: args.tweetId,
    sourceKey: args.config.sourceKey,
    sourceGroup: args.config.sourceGroup,
    // The NHL slate follows Eastern dates; UTC midnight occurs during games.
    date: moment().tz("America/New_York").format("YYYY-MM-DD"),
  });
  return requestLineSourceProcessor(args.config.processorPath, params);
}

/**
 * Which intake feeds a source's live queue (table tweet_intake_providers; see the IFTTT-TO-FXTWITTER-CUTOVER
 * debrief). IFTTT unless the row says fxtwitter: a missing table, missing row or failed read keeps the webhook working.
 */
async function activeTweetIntakeProvider(sourceKey: string): Promise<"ifttt" | "fxtwitter"> {
  try {
    const { data, error } = await (supabase.from("tweet_intake_providers" as any) as any)
      .select("provider").eq("source_key", sourceKey).maybeSingle();
    return !error && data?.provider === "fxtwitter" ? "fxtwitter" : "ifttt";
  } catch {
    return "ifttt";
  }
}

/** Small current-day retries; historic pending reports are never a live backfill. */
export async function retryPendingLineSourceEvents() {
  // A controlled pilot is retain-only; its pending carriers need separate processing authority.
  if (iftttIntakePilotConfigured()) return { attempted: 0, failed: 0, results: [], skipped: "controlled_intake" as const };
  const date = moment().tz("America/New_York").format("YYYY-MM-DD");
  const sources = [
    { sourceKey: "gamedaylines", sourceGroup: "gdl_suite" },
    { sourceKey: "gamedaygoalies", sourceGroup: "gdl_suite" },
    { sourceKey: "gamedaynewsnhl", sourceGroup: "gdl_suite" },
    { sourceKey: "cccmiddleton", sourceGroup: "ccc" },
    { sourceKey: "dfofantasy", sourceGroup: "dfo" },
    { sourceKey: "nhl_rosters", sourceGroup: "nhl_rosters" },
  ];
  const results = await Promise.all(sources.map(async ({ sourceKey, sourceGroup }) => ({
    sourceKey,
    ...await requestLineSourceProcessor(sourceKey === "cccmiddleton" ? "/api/v1/db/update-lines-ccc" : "/api/v1/db/update-line-sources", new URLSearchParams({
      sourceKey, sourceGroup, date, limit: "5", currentDayOnly: "true",
    })),
  })));
  return { attempted: results.length, failed: results.filter((result) => !result.success).length,
    timedOut: results.filter((result) => result.timedOut).length, results };
}

/**
 * Flat audit fields for a Starter Board capture pass (the cron audit keeps scalars only): counts, and each failed
 * sub-call as sourceKey:status-or-timeout, with the processor's own failed-event count when it reported one.
 */
export function lineSourceCaptureAudit(capture: { attempted: number; failed: number; timedOut?: number;
  results?: Array<{ sourceKey: string; success: boolean; status: number | null; timedOut?: boolean; eventsFailed?: number }> }) {
  const failures = (capture.results ?? []).filter((result) => !result.success).map((result) =>
    `${result.sourceKey}:${result.timedOut ? "timeout" : result.status ?? "no_response"}${result.eventsFailed != null ? `:events_failed=${result.eventsFailed}` : ""}`);
  return { captureAttempted: capture.attempted, captureFailed: capture.failed, captureTimedOut: capture.timedOut ?? 0,
    captureFailures: failures.length ? failures.join(";") : null };
}

/** Only counts leave a failed processor body; its text, ids and errors stay in the processor's own audit. */
async function processorEventCounts(response: Response) {
  try {
    const body = await response.json() as { summary?: Record<string, unknown> } | null;
    const count = (value: unknown) => typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;
    const eventsFailed = count(body?.summary?.eventsFailed), eventsProcessed = count(body?.summary?.eventsProcessed);
    return { ...(eventsFailed != null ? { eventsFailed } : {}), ...(eventsProcessed != null ? { eventsProcessed } : {}) };
  } catch {
    return {};
  }
}

async function requestLineSourceProcessor(path: string, params: URLSearchParams) {
  const headers: Record<string, string> = {};

  if (process.env.CRON_SECRET) {
    headers.Authorization = `Bearer ${process.env.CRON_SECRET}`;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 25_000);
  try {
    const origin = getBaseUrl();
    const url = new URL(`${path}?${params.toString()}`, origin);
    if (url.origin !== origin) throw new Error("Processor must share the configured origin");
    const response = await fetch(url, {
      method: "POST",
      headers,
      redirect: "error",
      signal: controller.signal,
    });

    if (!response.ok) {
      return {
        success: false,
        status: response.status,
        timedOut: false,
        error: "Processor request failed",
        ...await processorEventCounts(response),
      };
    }

    return {
      success: true,
      status: response.status,
      timedOut: false,
    };
  } catch {
    // Starter Board's own 25 s abort: the processor may still finish, and its event leases stop a double claim.
    return {
      success: false,
      status: null,
      timedOut: controller.signal.aborted,
      error: "Processor request failed",
    };
  } finally {
    clearTimeout(timeout);
  }
}

function formatSupabaseError(error: unknown): string {
  if (!error || typeof error !== "object") return String(error);
  const record = error as Record<string, unknown>;
  return JSON.stringify({
    code: record.code,
    message: record.message,
    details: record.details,
    hint: record.hint,
  });
}

export function createLineSourceIftttReceiver(
  config: LineSourceIftttReceiverConfig,
) {
  return async function handler(
    req: NextApiRequest,
    res: NextApiResponse<ResponseBody>,
  ) {
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      return res.status(405).json({
        success: false,
        error: "Method not allowed",
      });
    }

    const expectedSecret = resolveIftttWebhookSecret(config.secretEnvVar);
    if (!expectedSecret) {
      return res.status(500).json({
        success: false,
        error: `${config.secretEnvVar} is not configured`,
      });
    }

    if (!secretsMatch(getSecretFromRequest(req), expectedSecret)) {
      return res.status(401).json({
        success: false,
        error: "Unauthorized",
      });
    }

    const table = config.eventTable ?? "line_source_ifttt_events";
    let intake: ReturnType<typeof iftttIntakeConfiguration>;
    try {
      intake = iftttIntakeConfiguration({ table, sourceGroup: config.sourceGroup,
        sourceKey: config.sourceKey, sourceAccount: config.sourceAccount });
    } catch {
      return res.status(503).json({ success: false, error: "Controlled IFTTT intake is unavailable" });
    }

    const text = getBodyValue(req.body, ["text", "Text"]);
    const username = getBodyValue(req.body, ["username", "UserName"]);
    const linkToTweet = getBodyValue(req.body, [
      "link_to_tweet",
      "linkToTweet",
      "LinkToTweet",
    ]);
    const createdAt = getBodyValue(req.body, [
      "created_at",
      "createdAt",
      "CreatedAt",
    ]);
    const tweetEmbedCode = getBodyValue(req.body, [
      "tweet_embed_code",
      "tweetEmbedCode",
      "TweetEmbedCode",
    ]);
    const sourceAccount =
      getBodyValue(req.body, ["source_account", "sourceAccount"]) ??
      config.sourceAccount;
    if (config.enforceSourceAccount &&
        sourceAccount.replace(/^@/, "").toLowerCase() !== config.sourceAccount.toLowerCase()) {
      return res.status(400).json({
        success: false,
        error: "Unexpected source account",
      });
    }
    const tweetId = extractTweetId(linkToTweet);
    if (intake.controlled && !tweetId) {
      return res.status(400).json({ success: false, error: "Controlled IFTTT intake requires a post identity" });
    }
    const shouldProcessImmediately = req.query.process == null
      ? starterBoardFlags().capture
      : parseBooleanQueryFlag(req.query.process);

    if (!linkToTweet && !text) {
      return res.status(400).json({
        success: false,
        error: "Expected at least link_to_tweet or text in request body",
      });
    }

    // Cutover: once the scraper feeds this account, IFTTT deliveries are acknowledged and dropped, so a repost is
    // never queued twice (IFTTT keys it by the wrapper's id, the scraper by the original's). Checked after the request is
    // validated, so a bad delivery is still rejected without a database read; the controlled-intake pilot keeps its own rules.
    if (!intake.controlled && await activeTweetIntakeProvider(config.sourceKey) === "fxtwitter") {
      return res.status(200).json({ success: true, sourceKey: config.sourceKey, tweetId: null,
        processingStatus: "ignored_provider_fxtwitter" });
    }

    const row = {
      source: "ifttt",
      ...(config.eventTable === "lines_ccc_ifttt_events" ? {} : { source_group: config.sourceGroup, source_key: config.sourceKey }),
      source_account: sourceAccount,
      username,
      text,
      link_to_tweet: linkToTweet,
      tweet_id: tweetId,
      tweet_embed_code: tweetEmbedCode,
      tweet_created_at: parseIftttDateToIso(createdAt),
      created_at_label: createdAt,
      processing_status: "pending",
      raw_payload: req.body && typeof req.body === "object" ? req.body : {},
      updated_at: new Date().toISOString(),
    };

    let receipt: Awaited<ReturnType<typeof retainIftttRawReceipt>> | undefined;
    let error: unknown;
    if (intake.controlled) {
      try { receipt = await retainIftttRawReceipt({ db: supabase as any, table, row, policy: intake.policy, scope: intake.scope }); }
      catch (failure) { error = failure; }
    } else {
      const query = supabase.from(table as any);
      ({ error } = tweetId
        ? await query.upsert(row as any, {
            onConflict: table === "lines_ccc_ifttt_events" ? "tweet_id" : "source_key,tweet_id",
            ignoreDuplicates: true,
          })
        : await query.insert(row as any));
    }

    if (error) {
      console.error(
        "Line source IFTTT tweet ingest failed:",
        formatSupabaseError(error),
      );
      return res.status(500).json({
        success: false,
        error: error instanceof IftttIntakeOutcomeUnknown ? error.message : "Failed to store IFTTT event",
        ...(error instanceof IftttIntakeOutcomeUnknown ? { outcome: "unknown" as const } : {}),
      });
    }

    const processor =
      !intake.controlled && shouldProcessImmediately && tweetId && !receipt?.requiresReview
        ? await processStoredTweetEvent({ config, tweetId })
        : undefined;

    if (processor && !processor.success && !processor.skipped) {
      console.warn("Line source IFTTT processor follow-up failed:", processor);
    }

    return res.status(200).json({
      success: true,
      sourceKey: config.sourceKey,
      tweetId,
      processingStatus: receipt?.requiresReview ? "held_for_review" : processor ? "processed_attempted" : "pending",
      ...(receipt ? { receipt } : {}),
      ...(processor ? { processor } : {}),
    });
  };
}
