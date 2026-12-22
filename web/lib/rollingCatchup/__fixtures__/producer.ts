// The real rolling producer, pointed at the local shim. The producer builds its client at import and calls
// dotenv.config on .env.local; dotenv never replaces a value that is already set, so both are set first, and this
// refuses to load the producer for anything but a loopback URL.
type Producer = typeof import("lib/supabase/Upserts/fetchRollingPlayerAverages");

export function assertLoopback(url: string | undefined): asserts url is string {
  let host = "";
  try { host = new URL(url ?? "").hostname; } catch { /* falls through to the refusal */ }
  if (host !== "127.0.0.1" && host !== "[::1]" && host !== "localhost") {
    throw new Error("Refusing to load the rolling producer: NEXT_PUBLIC_SUPABASE_URL is not a loopback address.");
  }
}

/** The producer binds its URL once per process, so a test file loads it once and swaps the shim's database. */
export async function loadProducer(url: string): Promise<Producer> {
  assertLoopback(url);
  process.env.NEXT_PUBLIC_SUPABASE_URL = url;
  process.env.SUPABASE_SERVICE_ROLE_KEY = "local-test-key";
  delete process.env.PP_SHARE_SERVING_ENABLED;
  const producer = await import("lib/supabase/Upserts/fetchRollingPlayerAverages");
  assertLoopback(process.env.NEXT_PUBLIC_SUPABASE_URL);
  if (process.env.NEXT_PUBLIC_SUPABASE_URL !== url) throw new Error("The producer environment changed during import.");
  return producer;
}

/** Test output only: the producer logs every phase of every player. */
export function quietProducerLogs(): () => void {
  const methods = ["info", "debug", "warn", "time", "timeEnd", "log"] as const;
  const originals = methods.map((method) => console[method]);
  for (const method of methods) (console as unknown as Record<string, unknown>)[method] = () => undefined;
  return () => methods.forEach((method, index) => { (console as unknown as Record<string, unknown>)[method] = originals[index]; });
}
