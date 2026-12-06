// The commit SHA a FORGE writer records for its deployment (TJ S2 hold, 2026-12-05).
//
// A Git-built deployment carries Vercel's native VERCEL_GIT_COMMIT_SHA. An exact-source CLI archive has no native value,
// so its release sets a deployment-scoped GIT_SHA for both build and runtime. That label alone could be guessed or
// inherited from a project or team setting, so the fallback is honoured only when it equals the commit this artifact
// was built and admitted with: next.config.js inlines the admitted SHA as the server-bundle constant
// `__FORGE_BUILD_COMMIT_SHA__` (scripts/forge-build-admission.ts), and no env var, `.env` file or shell can define it.
//
// - native only: used as today (any non-empty value), unless the build inlined a different SHA;
// - GIT_SHA only: used only when it is a full SHA equal to the inlined build SHA ("bound_fallback");
// - both set and different, or either different from the inlined build SHA: conflict, no SHA;
// - neither: missing, no SHA.
// Callers treat a null SHA as unknown provenance and fail closed.
//
// This module is outside the FORGE producer closure while only H10 imports it. Importing it from a closure file changes
// the closure hash, which then needs its own verification (lib/projections/verifiedForgeReleases.ts).

declare const __FORGE_BUILD_COMMIT_SHA__: string | undefined;

const FULL_SHA = /^[0-9a-f]{40}$/;

export type DeploymentCommitSha =
  | { sha: string; basis: "native" | "bound_fallback" }
  | { sha: null; reason: "missing" | "conflict" | "unbound" | "malformed" };

/** The commit this server bundle was built and admitted with, or null in anything a production build did not compile. */
export function buildCommitSha(): string | null {
  const value = typeof __FORGE_BUILD_COMMIT_SHA__ === "string" ? __FORGE_BUILD_COMMIT_SHA__ : null;
  return value !== null && FULL_SHA.test(value) ? value : null;
}

/** Pure: the deployment's commit SHA from its runtime env and the inlined build SHA (`built`). */
export function resolveDeploymentCommitSha(env: Record<string, string | undefined>,
  built: string | null = buildCommitSha()): DeploymentCommitSha {
  const native = env.VERCEL_GIT_COMMIT_SHA?.trim() || null, stamped = env.GIT_SHA?.trim() || null;
  if (!native && !stamped) return { sha: null, reason: "missing" };
  if (native && stamped && native !== stamped) return { sha: null, reason: "conflict" };
  if (native) return built !== null && built !== native ? { sha: null, reason: "conflict" } : { sha: native, basis: "native" };
  if (!FULL_SHA.test(stamped!)) return { sha: null, reason: "malformed" };
  if (built === null) return { sha: null, reason: "unbound" };
  return built === stamped ? { sha: stamped!, basis: "bound_fallback" } : { sha: null, reason: "conflict" };
}
