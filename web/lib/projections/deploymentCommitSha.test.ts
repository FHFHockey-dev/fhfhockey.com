import { afterEach, describe, expect, it } from "vitest";

import { buildCommitSha, resolveDeploymentCommitSha } from "./deploymentCommitSha";

const S2 = "ffd09acb9081947b4de14f51c6d354cd5da8b675", H = "5631aa41b7c4edc5d94e25a5c071294cbba18030";
const global = globalThis as Record<string, unknown>;
afterEach(() => { delete global.__FORGE_BUILD_COMMIT_SHA__; });

describe("resolveDeploymentCommitSha", () => {
  it("Git-built: uses the native SHA, with or without a matching build SHA", () => {
    expect(resolveDeploymentCommitSha({ VERCEL_GIT_COMMIT_SHA: S2 }, S2)).toEqual({ sha: S2, basis: "native" });
    expect(resolveDeploymentCommitSha({ VERCEL_GIT_COMMIT_SHA: S2 }, null)).toEqual({ sha: S2, basis: "native" });
    expect(resolveDeploymentCommitSha({ VERCEL_GIT_COMMIT_SHA: ` ${S2}\n`, GIT_SHA: S2 }, S2)).toEqual({ sha: S2, basis: "native" });
    // The native path is unchanged: any non-empty value, as the local H10 rehearsal passes.
    expect(resolveDeploymentCommitSha({ VERCEL_GIT_COMMIT_SHA: "local-rehearsal-code-version" }, null))
      .toEqual({ sha: "local-rehearsal-code-version", basis: "native" });
  });

  it.each([[undefined], [""], ["  "]])("CLI-uploaded (native %j): uses GIT_SHA only when the build was admitted with it", native => {
    expect(resolveDeploymentCommitSha({ VERCEL_GIT_COMMIT_SHA: native, GIT_SHA: S2 }, S2)).toEqual({ sha: S2, basis: "bound_fallback" });
    expect(resolveDeploymentCommitSha({ VERCEL_GIT_COMMIT_SHA: native, GIT_SHA: S2 }, H)).toEqual({ sha: null, reason: "conflict" });
    expect(resolveDeploymentCommitSha({ VERCEL_GIT_COMMIT_SHA: native, GIT_SHA: S2 }, null)).toEqual({ sha: null, reason: "unbound" });
    expect(resolveDeploymentCommitSha({ VERCEL_GIT_COMMIT_SHA: native, GIT_SHA: S2.slice(0, 12) }, S2)).toEqual({ sha: null, reason: "malformed" });
    expect(resolveDeploymentCommitSha({ VERCEL_GIT_COMMIT_SHA: native, GIT_SHA: S2.toUpperCase() }, S2)).toEqual({ sha: null, reason: "malformed" });
    expect(resolveDeploymentCommitSha({ VERCEL_GIT_COMMIT_SHA: native }, S2)).toEqual({ sha: null, reason: "missing" });
    expect(resolveDeploymentCommitSha({ VERCEL_GIT_COMMIT_SHA: native, GIT_SHA: "" }, S2)).toEqual({ sha: null, reason: "missing" });
  });

  it("fails closed on conflicting provenance", () => {
    expect(resolveDeploymentCommitSha({ VERCEL_GIT_COMMIT_SHA: H, GIT_SHA: S2 }, null)).toEqual({ sha: null, reason: "conflict" });
    expect(resolveDeploymentCommitSha({ VERCEL_GIT_COMMIT_SHA: H, GIT_SHA: S2 }, S2)).toEqual({ sha: null, reason: "conflict" });
    expect(resolveDeploymentCommitSha({ VERCEL_GIT_COMMIT_SHA: H }, S2)).toEqual({ sha: null, reason: "conflict" });
  });

  it("reads the build SHA only from the bundler constant, never from env", () => {
    expect(buildCommitSha()).toBeNull();
    process.env.__FORGE_BUILD_COMMIT_SHA__ = S2;
    expect(buildCommitSha()).toBeNull();
    delete process.env.__FORGE_BUILD_COMMIT_SHA__;
    global.__FORGE_BUILD_COMMIT_SHA__ = ""; // a build admitted without a commit
    expect(buildCommitSha()).toBeNull();
    expect(resolveDeploymentCommitSha({ GIT_SHA: S2 })).toEqual({ sha: null, reason: "unbound" });
    global.__FORGE_BUILD_COMMIT_SHA__ = S2; // as a production build's DefinePlugin supplies it
    expect(buildCommitSha()).toBe(S2);
    expect(resolveDeploymentCommitSha({ VERCEL_GIT_COMMIT_SHA: "", GIT_SHA: S2 })).toEqual({ sha: S2, basis: "bound_fallback" });
  });
});
