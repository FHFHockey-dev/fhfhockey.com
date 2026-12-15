// Next.js server start hook: registers the runtime-switch loaders once per Node server instance, so every server path
// (not only the routes that import them) reads current switches. Client bundles never import these modules.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  try {
    await import("./lib/sources/aliasReview/switches.server");
  } catch (error) {
    console.warn("[featureSwitches] alias switch loader not registered; alias switches read OFF", error);
  }
}
