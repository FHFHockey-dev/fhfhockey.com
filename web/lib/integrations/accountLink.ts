import crypto from "crypto";
import type { NextApiRequest, NextApiResponse } from "next";

import { requireApiUser } from "lib/api/requireApiUser";

import { getPatreonConfiguration } from "./patreon/config";
import { getYahooClientCredentials } from "./yahoo/config";

/**
 * Linking a Yahoo or Patreon account, between Connect and saving.
 *
 * The approval comes back to the browser, not to a person: somebody else may be signed in by then. So the callback only
 * puts the unused code in a sealed cookie, and /account/link asks the finish route to use it with the signed-in person's
 * own checked session. The finish route links it only for the person who pressed Connect.
 */
export type LinkProvider = "yahoo" | "patreon";
type Stage = "start" | "finish";

/** Kept from Connect until the provider sends the browser back. */
export type LinkStart = { personId: string; next: string; stateHash: string; browserBinding: string };
/** Kept from there until the person's own page finishes the link. */
export type PendingLink = { personId: string; next: string; code: string; state: string; browserBinding: string };

const LIFETIME_SECONDS: Record<Stage, number> = { start: 15 * 60, finish: 5 * 60 };
/** With these the sealed cookie stays well under the 4 KB a browser keeps. Every page that starts a link is far below. */
const NEXT_LIMIT_BYTES = 512;
const CODE_LIMIT = 512;
const IV_BYTES = 12;
const TAG_BYTES = 16;

const cookieName = (provider: LinkProvider, stage: Stage) => `fhfh_${provider}_${stage === "start" ? "oauth" : "link"}`;
const cookiePath = (provider: LinkProvider, stage: Stage) => `/api/v1/account/${provider}/${stage === "start" ? "callback" : "finish"}`;
const label = (provider: LinkProvider, stage: Stage) => `fhfh account link v1 ${provider} ${stage}`;

function sealingKey(provider: LinkProvider, stage: Stage) {
  const secret = provider === "yahoo" ? getYahooClientCredentials().clientSecret : getPatreonConfiguration().clientSecret;
  return new Uint8Array(crypto.hkdfSync("sha256", secret, "", label(provider, stage), 32));
}

function seal(provider: LinkProvider, stage: Stage, content: LinkStart | PendingLink) {
  const iv = new Uint8Array(crypto.randomBytes(IV_BYTES));
  const cipher = crypto.createCipheriv("aes-256-gcm", sealingKey(provider, stage), iv);
  const plain = JSON.stringify({ ...content, provider, stage, expiresAt: Date.now() + LIFETIME_SECONDS[stage] * 1000 });
  const sealed = `${cipher.update(plain, "utf8", "hex")}${cipher.final("hex")}`;
  return Buffer.from(`${Buffer.from(iv).toString("hex")}${cipher.getAuthTag().toString("hex")}${sealed}`, "hex").toString("base64url");
}

/** Null for anything that is not exactly what was sealed for this provider and stage, or is too old. */
function unseal(provider: LinkProvider, stage: Stage, value: string | undefined) {
  if (!value) return null;
  const key = sealingKey(provider, stage);
  try {
    const bytes = new Uint8Array(Buffer.from(value, "base64url"));
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, bytes.slice(0, IV_BYTES), { authTagLength: TAG_BYTES });
    decipher.setAuthTag(bytes.slice(IV_BYTES, IV_BYTES + TAG_BYTES));
    const sealed = Buffer.from(bytes.slice(IV_BYTES + TAG_BYTES)).toString("hex");
    const content = JSON.parse(`${decipher.update(sealed, "hex", "utf8")}${decipher.final("utf8")}`) as Record<string, unknown>;
    if (content.provider !== provider || content.stage !== stage || !content.personId) return null;
    return typeof content.expiresAt === "number" && content.expiresAt > Date.now() ? content : null;
  } catch {
    return null;
  }
}

function cookie(provider: LinkProvider, stage: Stage, value: string, maxAge: number, callbackUrl: string) {
  // Only a local development server is reached without https.
  const secure = /^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(callbackUrl) ? "" : "; Secure";
  // The provider's site sends the browser to the callback, so that cookie can't be Strict. The finish route is only ever called by our own page.
  return `${cookieName(provider, stage)}=${value}; HttpOnly; SameSite=${stage === "start" ? "Lax" : "Strict"}; Path=${cookiePath(provider, stage)}; Max-Age=${maxAge}${secure}`;
}

const sha256 = (value: string) => crypto.createHash("sha256").update(value).digest("hex");
const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

/** False for a path too long for the cookie; the link then returns to the account page. */
export const linkCanReturnTo = (next: string) => Buffer.byteLength(next) <= NEXT_LIMIT_BYTES;

/** The cookie for a link that is being started. `next` must already be checked to stay on this site. */
export function startLinkCookie(args: {
  provider: LinkProvider;
  personId: string;
  next: string;
  state: string;
  browserBinding?: string;
  callbackUrl: string;
}) {
  const { provider, personId, next, state, browserBinding = "", callbackUrl } = args;
  if (!linkCanReturnTo(next)) throw new Error("The return path is too long.");
  const value = seal(provider, "start", { personId, next, stateHash: sha256(state), browserBinding });
  return cookie(provider, "start", value, LIFETIME_SECONDS.start, callbackUrl);
}

/** Sends the browser on from the provider. Nothing is exchanged or saved here. */
export function handleLinkCallback(
  req: NextApiRequest,
  res: NextApiResponse,
  options: {
    provider: LinkProvider;
    providerName: string;
    callbackUrl: string;
    buildRedirect: (next: string, status: "error", message: string) => string;
  },
) {
  const { provider, providerName, callbackUrl, buildRedirect } = options;
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method Not Allowed" });
  }

  const start = unseal(provider, "start", req.cookies[cookieName(provider, "start")]) as LinkStart | null;
  const state = first(req.query.state);
  // On a phone the approval can come back in another browser or inside the provider's app, where nobody may be signed in.
  // So the reason is shown on our own page, which needs no sign-in for it.
  if (!start) return res.redirect(`/account/link?provider=${provider}&problem=browser`);
  // A newer link started in another tab keeps its cookie.
  if (!state || sha256(state) !== start.stateHash) return res.redirect(`/account/link?provider=${provider}&problem=newer`);

  const used = cookie(provider, "start", "", 0, callbackUrl);
  const code = first(req.query.code);
  if (req.query.error || !code || code.length > CODE_LIMIT) {
    res.setHeader("Set-Cookie", used);
    return res.redirect(buildRedirect(start.next, "error", first(req.query.error) === "access_denied"
      ? `${providerName} was not connected, because the request was declined.`
      : `${providerName} could not be connected. Please try again.`));
  }
  const pending = seal(provider, "finish", { personId: start.personId, next: start.next, code, state, browserBinding: start.browserBinding });
  res.setHeader("Set-Cookie", [used, cookie(provider, "finish", pending, LIFETIME_SECONDS.finish, callbackUrl)]);
  return res.redirect(`/account/link?provider=${provider}`);
}

/**
 * The link waiting in this browser, only if the checked signed-in person is the one who asked for it.
 * Otherwise it answers the request itself and returns null. Whatever the answer, the link can't be tried again.
 */
export async function takePendingLink(
  req: NextApiRequest,
  res: NextApiResponse,
  options: { provider: LinkProvider; providerName: string; callbackUrl: string },
): Promise<PendingLink | null> {
  const { provider, providerName, callbackUrl } = options;
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Set-Cookie", cookie(provider, "finish", "", 0, callbackUrl));
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    res.status(405).json({ error: "Method Not Allowed" });
    return null;
  }
  const user = await requireApiUser(req, res);
  if (!user) return null;
  const pending = unseal(provider, "finish", req.cookies[cookieName(provider, "finish")]) as PendingLink | null;
  if (!pending) {
    refuseUsedLink(res, providerName);
    return null;
  }
  if (pending.personId !== user.id) {
    refuseOtherPerson(res);
    return null;
  }
  return pending;
}

export function refuseUsedLink(res: NextApiResponse, providerName: string) {
  return res.status(410).json({
    error: `There is no ${providerName} connection waiting to be finished. If you just connected it, check your account settings. Otherwise, start it again.`,
    code: "LINK_NOT_WAITING",
  });
}

export function refuseOtherPerson(res: NextApiResponse) {
  return res.status(403).json({
    error: "This connection was started by a different account, so nothing was linked. Start it again from your own account settings.",
    code: "LINK_OTHER_ACCOUNT",
  });
}
