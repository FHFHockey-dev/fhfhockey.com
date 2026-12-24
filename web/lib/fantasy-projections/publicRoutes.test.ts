import type { NextApiRequest, NextApiResponse } from "next";
import { afterEach, describe, expect, it, vi } from "vitest";

const reply = vi.hoisted(() => ({ value: { data: null, error: null } as { data: unknown; error: unknown } }));
vi.mock("lib/supabase/server", () => {
  const query: any = new Proxy({}, { get: (_t, key) => key === "then" ? (done: (v: unknown) => void) => done(reply.value) : () => query });
  return { getServiceRoleClient: () => ({ from: () => query }) };
});
vi.mock("lib/player-forecasts/runtimeSafety", () => ({ playerForecastRuntimeBoundary: () => ({ allowed: true }) }));

import detail from "../../pages/api/v1/fantasy-projections/players/[fhfhPlayerId]";
import players from "../../pages/api/v1/fantasy-projections/players";
import releases from "../../pages/api/v1/fantasy-projections/releases";
import teams from "../../pages/api/v1/fantasy-projections/teams";

async function call(handler: typeof releases) {
  const out = { status: 200, body: null as any };
  const res = {
    setHeader: () => res,
    status: (code: number) => { out.status = code; return res; },
    json: (body: unknown) => { out.body = body; return res; },
  } as unknown as NextApiResponse;
  await handler({ method: "GET", query: { seasonId: "20262027", view: "current", fhfhPlayerId: "7" } } as unknown as NextApiRequest, res);
  return out;
}

describe("public fantasy-projection routes", () => {
  afterEach(() => vi.restoreAllMocks());

  it.each([["releases", releases], ["players", players], ["teams", teams], ["player", detail]] as const)(
    "%s hides a database error from visitors and logs it",
    async (_name, handler) => {
      const error = { code: "42703", message: "column metric_set_version does not exist" };
      reply.value = { data: null, error };
      const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const result = await call(handler);
      expect(result.status).toBe(500);
      expect(result.body).toEqual({ success: false, message: "Projections can't be loaded right now. Please try again later." });
      expect(logged).toHaveBeenCalledWith(expect.stringContaining("fantasy-projections/"), error);
    },
  );

  it.each([["players", players], ["teams", teams], ["player", detail]] as const)(
    "%s answers 404 in plain words when nothing is published",
    async (_name, handler) => {
      reply.value = { data: null, error: null };
      const result = await call(handler);
      expect(result.status).toBe(404);
      expect(result.body.message).toBe("No projections are published for this view yet.");
    },
  );
});
