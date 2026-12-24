import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  class TestPatreonApiError extends Error {
    constructor(
      message: string,
      public readonly statusCode: number,
      public readonly retryAfterSeconds?: number,
    ) {
      super(message);
    }
  }
  return {
    TestPatreonApiError,
    requireApiUser: vi.fn(),
    getPatreonState: vi.fn(),
    refreshPatreonAccount: vi.fn(),
    disconnectPatreonAccount: vi.fn(),
    createPatreonAuthorizationRequest: vi.fn(),
    sanitizePatreonNextPath: vi.fn(),
  };
});

vi.mock("lib/api/requireApiUser", () => ({
  requireApiUser: mocks.requireApiUser,
}));
vi.mock("lib/integrations/patreon/config", () => ({
  PATREON_CONNECT_DEFAULT_NEXT: "/account?section=patreon",
  isPatreonConfigured: () => true,
}));
vi.mock("lib/integrations/patreon/sync", () => ({
  getPatreonState: mocks.getPatreonState,
  refreshPatreonAccount: mocks.refreshPatreonAccount,
  disconnectPatreonAccount: mocks.disconnectPatreonAccount,
}));
vi.mock("lib/integrations/patreon/oauth", () => ({
  PatreonApiError: mocks.TestPatreonApiError,
  createPatreonAuthorizationRequest: mocks.createPatreonAuthorizationRequest,
  sanitizePatreonNextPath: mocks.sanitizePatreonNextPath,
}));

import statusHandler from "../../../../../../pages/api/v1/account/patreon";
import connectHandler from "../../../../../../pages/api/v1/account/patreon/connect";
import refreshHandler from "../../../../../../pages/api/v1/account/patreon/refresh";
import disconnectHandler from "../../../../../../pages/api/v1/account/patreon/disconnect";

function response() {
  return {
    statusCode: 200,
    body: null as any,
    headers: {} as Record<string, string>,
    redirectTarget: "",
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    setHeader(name: string, value: string) {
      this.headers[name] = value;
    },
    json(body: any) {
      this.body = body;
      return this;
    },
    redirect(target: string) {
      this.redirectTarget = target;
      return this;
    },
  } as any;
}

describe("Patreon account API routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireApiUser.mockResolvedValue({ id: "user-1" });
    mocks.getPatreonState.mockResolvedValue({
      account: null,
      entitlement: null,
      latestRun: null,
    });
    mocks.sanitizePatreonNextPath.mockReturnValue("/account?section=patreon");
    mocks.createPatreonAuthorizationRequest.mockReturnValue({
      authorizationUrl: "https://www.patreon.com/oauth2/authorize?state=signed",
      browserCookie: "fhfh_patreon_oauth=sealed; HttpOnly",
    });
    mocks.refreshPatreonAccount.mockResolvedValue({
      snapshot: { isEligibleSupporter: true },
      cooldownUntil: "2026-07-14T15:01:00Z",
    });
    mocks.disconnectPatreonAccount.mockResolvedValue({ disconnected: true });
  });

  it("returns owner state and starts signed account-settings OAuth", async () => {
    const statusRes = response();
    await statusHandler({ method: "GET", headers: {} } as any, statusRes);
    expect(mocks.getPatreonState).toHaveBeenCalledWith("user-1");
    expect(statusRes.body.configured).toBe(true);

    const connectRes = response();
    await connectHandler(
      {
        method: "POST",
        headers: {},
        body: { next: "/account?section=patreon" },
      } as any,
      connectRes,
    );
    expect(connectRes.body.authorizationUrl).toContain("patreon.com");
    expect(connectRes.headers["Set-Cookie"]).toContain("HttpOnly");
    expect(mocks.createPatreonAuthorizationRequest).toHaveBeenCalledWith(
      expect.anything(),
      "user-1",
      "/account?section=patreon",
    );
  });

  it("returns cooldown errors", async () => {
    mocks.refreshPatreonAccount.mockRejectedValue(
      new mocks.TestPatreonApiError("Cooling down", 429, 12),
    );
    const refreshRes = response();
    await refreshHandler({ method: "POST", headers: {} } as any, refreshRes);
    expect(refreshRes.statusCode).toBe(429);
    expect(refreshRes.headers["Retry-After"]).toBe("12");
  });

  it("disconnects only through an authenticated POST route", async () => {
    const res = response();
    await disconnectHandler({ method: "POST", headers: {} } as any, res);
    expect(mocks.disconnectPatreonAccount).toHaveBeenCalledWith("user-1");
    expect(res.body).toEqual(
      expect.objectContaining({ success: true, disconnected: true }),
    );

    const methodRes = response();
    await disconnectHandler(
      { method: "DELETE", headers: {} } as any,
      methodRes,
    );
    expect(methodRes.statusCode).toBe(405);
  });

  it("keeps dependency details out of every Patreon route response", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const leak = () => new Error("relation private.connected_account_tokens denied Bearer secret");

    mocks.getPatreonState.mockRejectedValueOnce(leak());
    const statusRes = response();
    await statusHandler({ method: "GET", headers: {} } as any, statusRes);
    expect(statusRes.body).toEqual({
      error: "Patreon account state could not be loaded.",
      code: "PATREON_STATE_UNAVAILABLE",
    });

    mocks.createPatreonAuthorizationRequest.mockImplementationOnce(() => {
      throw new Error("PATREON_CLIENT_SECRET is not configured");
    });
    const connectRes = response();
    await connectHandler({ method: "POST", body: {}, headers: {} } as any, connectRes);
    expect(connectRes.body).toEqual({
      error: "Patreon authorization could not be started.",
      code: "PATREON_CONNECT_UNAVAILABLE",
    });

    mocks.disconnectPatreonAccount.mockRejectedValueOnce(leak());
    const disconnectRes = response();
    await disconnectHandler({ method: "POST", headers: {} } as any, disconnectRes);
    expect(disconnectRes.body).toEqual({
      error: "Patreon could not be disconnected.",
      code: "PATREON_DISCONNECT_UNAVAILABLE",
    });

    for (const [failure, status] of [
      [leak(), 500],
      [new mocks.TestPatreonApiError("Upstream relation private.connected_account_tokens denied Bearer secret", 502), 502],
    ] as const) {
      mocks.refreshPatreonAccount.mockRejectedValueOnce(failure);
      const refreshRes = response();
      await refreshHandler({ method: "POST", headers: {} } as any, refreshRes);
      expect(refreshRes.statusCode).toBe(status);
      expect(refreshRes.body).toEqual({
        error: "Patreon membership could not be refreshed.",
        code: "PATREON_REFRESH_UNAVAILABLE",
      });
    }

    for (const res of [statusRes, connectRes, disconnectRes]) {
      expect(res.statusCode).toBe(500);
      expect(JSON.stringify(res.body)).not.toMatch(/secret/i);
    }
    consoleError.mockRestore();
  });
});
