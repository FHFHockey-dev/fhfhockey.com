import crypto from "crypto";

type PlayerAliasReviewTokenPayload = {
  unresolvedId?: string;
  scope?: "pending_queue";
  exp: number;
};

const DEFAULT_TTL_SECONDS = 7 * 24 * 60 * 60;

function base64UrlEncode(value: string | Buffer): string {
  const buffer = typeof value === "string" ? Buffer.from(value) : value;
  return buffer
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function base64UrlDecode(value: string): string {
  const padded = `${value}${"=".repeat((4 - (value.length % 4)) % 4)}`;
  return Buffer.from(padded.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
}

function resolveSecret(): string | null {
  return process.env.PLAYER_ALIAS_REVIEW_TOKEN_SECRET ?? process.env.CRON_SECRET ?? null;
}

function sign(payload: string, secret: string): string {
  return base64UrlEncode(crypto.createHmac("sha256", secret).update(payload).digest());
}

export function createPlayerAliasReviewToken(args: {
  unresolvedId: string;
  ttlSeconds?: number;
  nowMs?: number;
}): string | null {
  const secret = resolveSecret();
  if (!secret) return null;

  const payload = base64UrlEncode(
    JSON.stringify({
      unresolvedId: args.unresolvedId,
      exp: Math.floor((args.nowMs ?? Date.now()) / 1000) + (args.ttlSeconds ?? DEFAULT_TTL_SECONDS),
    } satisfies PlayerAliasReviewTokenPayload)
  );
  return `${payload}.${sign(payload, secret)}`;
}

export function createPlayerAliasQueueReviewToken(args: {
  ttlSeconds?: number;
  nowMs?: number;
} = {}): string | null {
  const secret = resolveSecret();
  if (!secret) return null;

  const payload = base64UrlEncode(
    JSON.stringify({
      scope: "pending_queue",
      exp: Math.floor((args.nowMs ?? Date.now()) / 1000) + (args.ttlSeconds ?? DEFAULT_TTL_SECONDS),
    } satisfies PlayerAliasReviewTokenPayload)
  );
  return `${payload}.${sign(payload, secret)}`;
}

export function verifyPlayerAliasReviewToken(args: {
  token: string | null | undefined;
  unresolvedId: string | null | undefined;
  nowMs?: number;
  exactRowOnly?: boolean;
}): boolean {
  const secret = resolveSecret();
  if (!secret || !args.token) return false;

  if (args.token.split(".").length !== 2) return false;
  const [payloadPart, signaturePart] = args.token.split(".");
  if (!payloadPart || !signaturePart) return false;

  const expectedSignature = sign(payloadPart, secret);
  const supplied = Uint8Array.from(Buffer.from(signaturePart));
  const expected = Uint8Array.from(Buffer.from(expectedSignature));
  if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) {
    return false;
  }

  try {
    const payload = JSON.parse(base64UrlDecode(payloadPart)) as PlayerAliasReviewTokenPayload;
    const nowSeconds = Math.floor((args.nowMs ?? Date.now()) / 1000);
    if (!Number.isSafeInteger(payload.exp) || payload.exp <= nowSeconds) return false;
    if (payload.scope === "pending_queue") return args.exactRowOnly !== true;
    return Boolean(args.unresolvedId && payload.unresolvedId === args.unresolvedId);
  } catch {
    return false;
  }
}
