import { afterEach, describe, expect, it, vi } from "vitest";

import { codeVersion } from "./orchestration";

const S2 = "ffd09acb9081947b4de14f51c6d354cd5da8b675", H = "5631aa41b7c4edc5d94e25a5c071294cbba18030";
const global = globalThis as Record<string, unknown>;
afterEach(() => { vi.unstubAllEnvs(); delete global.__FORGE_BUILD_COMMIT_SHA__; });

describe("player forecast run code_version", () => {
  it("labels a Git build with its native SHA and a CLI archive with its build-bound GIT_SHA", () => {
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", H);
    expect(codeVersion()).toBe(H);
    global.__FORGE_BUILD_COMMIT_SHA__ = S2; // as the production build's DefinePlugin supplies it
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "");
    vi.stubEnv("GIT_SHA", S2);
    expect(codeVersion()).toBe(S2);
  });

  it("keeps the non-release label for missing, unbound or conflicting provenance", () => {
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "");
    vi.stubEnv("GIT_SHA", "");
    vi.stubEnv("NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA", "");
    expect(codeVersion()).toBe("local-dev");
    vi.stubEnv("GIT_SHA", S2); // no admitted build SHA
    expect(codeVersion()).toBe("local-dev");
    global.__FORGE_BUILD_COMMIT_SHA__ = S2;
    vi.stubEnv("VERCEL_GIT_COMMIT_SHA", H); // native and GIT_SHA differ
    expect(codeVersion()).toBe("local-dev");
  });
});
