// @vitest-environment node
import { createHmac } from "node:crypto";
import type { NextApiRequest, NextApiResponse } from "next";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import handler from "./handler";

// Regression cases for the dispatch guard (A3 sitting, Dec 8: the dispatch secret was saved to Vercel and Vault in two
// attempts). A Vault/Vercel mismatch, missing env or an early-dated dispatch must be answered before any Data API call.
const secret = "synthetic-dispatch-secret-0123456789abcdef";
const body = { dispatchId: "a3a3a3a3-0000-4000-8000-000000000001", dayNumber: 1, scheduledAt: "" };
const sign = (key: string) =>
  createHmac("sha256", key).update(`wigo-pilot-v1\n${body.dispatchId}\n${body.dayNumber}\n${body.scheduledAt}`).digest("hex");

async function dispatch(signature: string) {
  let code = 0;
  let json: Record<string, unknown> = {};
  const res = { setHeader() {}, status(n: number) { code = n; return this; }, json(v: Record<string, unknown>) { json = v; } };
  await handler({ method: "POST", query: {}, body, headers: { "x-wigo-pilot-signature": signature } } as unknown as NextApiRequest,
    res as unknown as NextApiResponse);
  return { code, status: json.status };
}

describe("wigo pilot dispatch guard", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("WIGO_PILOT_ENABLED", "true");
    vi.stubEnv("WIGO_PILOT_DISPATCH_SECRET", secret);
    const now = Date.now();
    body.scheduledAt = new Date(now - (now % 60_000) + 3_600_000).toISOString();
  });
  afterEach(() => {
    fetchMock.mockReset();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("refuses a dispatch signed with a different secret with 401 and no Data API call", async () => {
    expect(await dispatch(sign("synthetic-OTHER-dispatch-secret-0123456789abcdef"))).toEqual({ code: 401, status: "invalid_signature" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("answers 503 disabled when the enable flag is not in the deployment's env", async () => {
    vi.stubEnv("WIGO_PILOT_ENABLED", "");
    expect(await dispatch(sign(secret))).toEqual({ code: 503, status: "disabled" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("answers an early-dated, correctly signed dispatch with 409 outside_slot before any Data API call", async () => {
    expect(await dispatch(sign(secret))).toEqual({ code: 409, status: "outside_slot" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
