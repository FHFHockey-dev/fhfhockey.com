// @vitest-environment node
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ factory: vi.fn(), runner: vi.fn(), resolve: vi.fn() }));
vi.mock("node:module", () => ({ createRequire: () => ({ resolve: calls.resolve }) }));
vi.mock("./nativeProcessCaptureAdapter", () => ({ createNativeProcessCaptureAdapter: calls.factory }));
vi.mock("./nativeProcessCaptureRunner", () => ({ runNativeProcessCapture: calls.runner }));
vi.mock("node:fs", async original => {
  const real = await original<typeof import("node:fs")>();
  return { ...real, readFileSync: vi.fn(real.readFileSync), lstatSync: vi.fn(real.lstatSync), realpathSync: vi.fn(real.realpathSync) };
});
// An accidental real transport is never part of this suite.
vi.mock("node:http", () => { throw new Error("real HTTP forbidden"); });
vi.mock("node:https", () => { throw new Error("real HTTPS forbidden"); });
vi.mock("node:net", () => { throw new Error("real sockets forbidden"); });
vi.mock("node:tls", () => { throw new Error("real TLS forbidden"); });

const WEB = "/Users/tim/Code/fhfhockey.com/web";
const OUTPUT = "/Users/tim/Library/Application Support/fhfh-blsh-native-20261117T140500Z";
const ORIGIN = "https://fyhftlxokyjtpndbkfse.supabase.co";
const SLOT = "2026-11-17T14:05:00.000Z";
const originalArgs = process.execArgv;
// The script runs only in WEB. Model that launch folder from whichever checkout holds this test: paths under WEB
// open this checkout's files, and this checkout's real paths read back as WEB. Every pin is still hashed from real bytes.
const CHECKOUT = resolve(__dirname, "../..");
const under = (path: unknown, root: string): path is string => typeof path === "string" && (path === root || path.startsWith(`${root}/`));
const onDisk = <T>(path: T) => under(path, WEB) ? CHECKOUT + path.slice(WEB.length) : path;
const asLaunched = (path: string) => under(path, CHECKOUT) ? WEB + path.slice(CHECKOUT.length) : path;
let placed: Pick<typeof fs, "readFileSync" | "lstatSync" | "realpathSync">;
let directory: string;
let bootstrap: typeof import("./nativeProcessCaptureBootstrap").nativeProcessCaptureBootstrap;
let runtimeResolve: (target: string) => string;
const hash = (path: string) => createHash("sha256").update(new Uint8Array(fs.readFileSync(path))).digest("hex");
const receipt = () => ({ version: "fhfh.blsh.native-pilot-authorization.v1", approvedBy: "TJ", approvedAtUTC: "2026-11-16T20:00:00.000Z",
  approvalReference: "fixture:not-real-approval", operator: "fixture-operator", bootstrapSHA256: hash(resolve(__dirname, "nativeProcessCaptureBootstrap.ts")),
  slotStartUTC: SLOT, outputDirectory: OUTPUT, supabaseOrigin: ORIGIN, lifecycleMode: "disabled", maximumHTTPAttempts: 5,
  coordinationReceipt: "fixture:coordination", runtimeReceipt: "fixture:runtime", admissionReceipt: "fixture:admission" });
const writeReceipt = (change: Record<string, unknown> = {}) => {
  const path = join(directory, "synthetic-approval.json");
  fs.writeFileSync(path, JSON.stringify({ ...receipt(), ...change }), { mode: 0o600 });
  return path;
};
// A real launch has no undici dispatcher before the bootstrap's imports; the vitest worker does.
// The entry is non-configurable, so model the launch by assigning undefined, then restore it.
const DISPATCHER_KEY = Symbol.for("undici.globalDispatcher.1");
const dispatcherRegistry = globalThis as unknown as Record<symbol, unknown>;
let workerDispatcher: unknown;
beforeEach(async () => {
  workerDispatcher = dispatcherRegistry[DISPATCHER_KEY]; dispatcherRegistry[DISPATCHER_KEY] = undefined;
  vi.resetModules(); vi.clearAllMocks();
  const real = await vi.importActual<typeof import("node:fs")>("node:fs");
  const modules = await vi.importActual<typeof import("node:module")>("node:module");
  const nodeResolve = modules.createRequire(resolve(__dirname, "nativeProcessCaptureBootstrap.ts")).resolve;
  // Vitest does not install ts-node's .ts extension hook. Preserve Node's .js
  // preference, then model the explicit .ts fallback used by the approved CLI.
  runtimeResolve = target => {
    const file = onDisk(target);
    try { return asLaunched(nodeResolve(file)); } catch (error) {
      if (target.startsWith(`${WEB}/`) && real.existsSync(`${file}.ts`)) return asLaunched(nodeResolve(`${file}.ts`));
      throw error;
    }
  };
  placed = {
    readFileSync: ((path: fs.PathOrFileDescriptor, ...args: unknown[]) => Reflect.apply(real.readFileSync, real, [onDisk(path), ...args])) as typeof fs.readFileSync,
    lstatSync: ((path: fs.PathLike, ...args: unknown[]) => Reflect.apply(real.lstatSync, real, [onDisk(path), ...args])) as typeof fs.lstatSync,
    realpathSync: ((path: fs.PathLike) => asLaunched(real.realpathSync(onDisk(path)).toString())) as typeof fs.realpathSync,
  };
  vi.spyOn(process, "cwd").mockReturnValue(WEB);
  calls.resolve.mockImplementation(runtimeResolve);
  vi.mocked(fs.readFileSync).mockImplementation(placed.readFileSync);
  vi.mocked(fs.lstatSync).mockImplementation(placed.lstatSync);
  vi.mocked(fs.realpathSync).mockImplementation(placed.realpathSync);
  vi.useFakeTimers(); vi.setSystemTime(SLOT);
  process.execArgv = ["--require", "./node_modules/ts-node/register/transpile-only"];
  vi.stubEnv("NODE_PATH", "."); vi.stubEnv("DISABLE_V8_COMPILE_CACHE", "1");
  vi.stubEnv("TS_NODE_COMPILER_OPTIONS", '{"module":"commonjs","moduleResolution":"node"}');
  for (const key of ["NODE_OPTIONS", "NODE_EXTRA_CA_CERTS", "NODE_TLS_REJECT_UNAUTHORIZED", "NODE_USE_SYSTEM_CA", "NODE_USE_ENV_PROXY", "SSL_CERT_FILE", "SSL_CERT_DIR",
    "HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY", "https_proxy", "http_proxy", "all_proxy", "TS_NODE_PROJECT", "TS_NODE_SKIP_PROJECT", "TS_NODE_COMPILER", "TS_NODE_TRANSPILE_ONLY", "TS_NODE_REQUIRE",
    "TS_NODE_CWD", "TS_NODE_DIR", "TS_NODE_COMPILER_HOST", "TS_NODE_EMIT", "TS_NODE_SCOPE", "TS_NODE_SCOPE_DIR", "TS_NODE_SWC", "TS_NODE_TRANSPILER"])
    vi.stubEnv(key, undefined);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", ORIGIN); vi.stubEnv("NST_JOB_LIFECYCLE_ENABLED", undefined);
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("real fetch forbidden"); }));
  directory = fs.mkdtempSync(join(tmpdir(), "blsh-bootstrap-fixture-"));
  calls.factory.mockReturnValue({ synthetic: true }); calls.runner.mockResolvedValue({ state: "packet_complete_pending_review" });
  bootstrap = (await import("./nativeProcessCaptureBootstrap")).nativeProcessCaptureBootstrap;
});
afterEach(() => {
  dispatcherRegistry[DISPATCHER_KEY] = workerDispatcher;
  vi.mocked(process.cwd).mockRestore(); process.execArgv = originalArgs; vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals();
  fs.rmSync(directory, { recursive: true, force: true });
});

describe("one-shot native capture bootstrap, entirely offline", () => {
  it("defaults to check-only with no credential access, adapter call or output creation", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", undefined);
    const env = process.env;
    process.env = new Proxy(env, { get(target, key) {
      if (key === "NST_KEY" || key === "SUPABASE_SERVICE_ROLE_KEY") throw new Error("credential read forbidden");
      return Reflect.get(target, key);
    } });
    try {
      expect(await bootstrap([])).toMatchObject({ state: "offline_preflight_only", project: "unset", credentialsInspected: false, outputCreated: false, sourcePinsMatched: 9 });
    } finally { process.env = env; }
    expect(calls.factory).not.toHaveBeenCalled(); expect(calls.runner).not.toHaveBeenCalled(); expect(fetch).not.toHaveBeenCalled();
    expect(fs.existsSync(OUTPUT)).toBe(false);
  });

  it("invokes exactly one synthetic adapter and runner with fresh fixed scope and reviewed pins", async () => {
    const approved = writeReceipt();
    expect(await bootstrap(["--run", approved])).toMatchObject({ state: "packet_complete_pending_review", sourceAcceptance: false });
    expect(calls.factory).toHaveBeenCalledTimes(1); expect(calls.runner).toHaveBeenCalledTimes(1);
    const [input, adapter, output] = calls.runner.mock.calls[0];
    expect(input).toMatchObject({ lifecycleMode: "disabled", supabaseOrigin: ORIGIN, plan: { input: { plannedAtUTC: SLOT, date: "2026-11-11", groups: ["individual", "onIce"] } } });
    expect(input.sourceSHA256.runner).toBe("a74cbb0a59d4b3525572a2f71811b4777b36c63bdb26c42b4dea7ea911af81b0");
    expect(Object.keys(input.sourceSHA256)).toHaveLength(9); expect(adapter).toEqual({ synthetic: true }); expect(output).toBe(OUTPUT);
    await expect(bootstrap(["--run", approved])).rejects.toThrow("bootstrap_already_attempted");
    expect(calls.runner).toHaveBeenCalledTimes(1); expect(fetch).not.toHaveBeenCalled(); expect(fs.existsSync(OUTPUT)).toBe(false);
  });

  it.each([[], ["--run"], ["--run", "x", "--force"], ["--force"]].slice(1))("rejects malformed CLI %j before adapter access", async (...args) => {
    await expect(bootstrap(args as string[])).rejects.toThrow("bootstrap_arguments"); expect(calls.factory).not.toHaveBeenCalled();
  });

  it.each([
    { bootstrapSHA256: "0".repeat(64) }, { lifecycleMode: "enabled" }, { maximumHTTPAttempts: 8 },
    { outputDirectory: "/tmp/alternate" }, { supabaseOrigin: "https://example.invalid" }, { slotStartUTC: "2026-11-18T14:05:00.000Z" },
    { approvedBy: "fixture-no-human" }, { approvedAtUTC: "2026-11-18T14:05:00.000Z" }, { coordinationReceipt: "" }, { force: true },
  ])("rejects scope/evidence mismatch %j without adapter construction", async change => {
    await expect(bootstrap(["--run", writeReceipt(change)])).rejects.toThrow();
    expect(calls.factory).not.toHaveBeenCalled(); expect(calls.runner).not.toHaveBeenCalled();
  });

  it.each(["2026-11-17T14:04:59.999Z", "2026-11-17T14:06:00.000Z", "2026-11-19T00:00:00.000Z"])("rejects outside the one start window: %s", async now => {
    vi.setSystemTime(now); await expect(bootstrap(["--run", writeReceipt()])).rejects.toThrow("bootstrap_outside_approved_slot");
    expect(calls.factory).not.toHaveBeenCalled();
  });

  it.each([["NEXT_PUBLIC_SUPABASE_URL", undefined], ["NST_JOB_LIFECYCLE_ENABLED", "true"], ["NST_JOB_LIFECYCLE_ENABLED", "false"], ["NST_JOB_LIFECYCLE_ENABLED", ""]])("rejects configured environment mismatch %s=%s", async (key, value) => {
    vi.stubEnv(key!, value); await expect(bootstrap(["--run", writeReceipt()])).rejects.toThrow("bootstrap_configured_environment_mismatch"); expect(calls.factory).not.toHaveBeenCalled();
  });

  it("refuses an undici dispatcher registered before its imports, without adapter construction", async () => {
    dispatcherRegistry[DISPATCHER_KEY] = { constructor: { name: "Agent" } };
    await expect(bootstrap(["--run", writeReceipt()])).rejects.toThrow("bootstrap_global_dispatcher_preinstalled");
    expect(calls.factory).not.toHaveBeenCalled(); expect(calls.runner).not.toHaveBeenCalled();
  });

  it.each([
    ["it is started in", () => { vi.mocked(process.cwd).mockReturnValue("/Users/tim/other-copy/web"); }],
    ["its own file is in", () => { vi.mocked(fs.realpathSync).mockImplementation(((path: fs.PathLike) => { const real = placed.realpathSync(path) as string;
      return real.endsWith("Bootstrap.ts") ? real.replace(WEB, "/Users/tim/other-copy/web") : real; }) as typeof fs.realpathSync); }],
    ["the expected address links to", () => { vi.mocked(fs.realpathSync).mockImplementation(((path: fs.PathLike) =>
      path === WEB ? "/Users/tim/other-copy/web" : placed.realpathSync(path)) as typeof fs.realpathSync); }],
  ])("still refuses any other folder: the one %s", async (_which, elsewhere) => {
    elsewhere();
    await expect(bootstrap(["--check"])).rejects.toThrow("bootstrap_wrong_checkout");
    await expect(bootstrap(["--run", writeReceipt()])).rejects.toThrow("bootstrap_wrong_checkout");
    expect(calls.factory).not.toHaveBeenCalled(); expect(calls.runner).not.toHaveBeenCalled(); expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects runtime overrides during check without importing the adapter", async () => {
    vi.stubEnv("NODE_TLS_REJECT_UNAUTHORIZED", "0"); await expect(bootstrap(["--check"])).rejects.toThrow("bootstrap_runtime_override"); expect(calls.factory).not.toHaveBeenCalled();
  });

  it("rejects source drift instead of refreshing expected pins", async () => {
    vi.mocked(fs.readFileSync).mockImplementation(((path: fs.PathOrFileDescriptor, ...args: unknown[]) =>
      path === join(WEB, "lib/nst/client.ts") ? Buffer.from("changed source") : Reflect.apply(placed.readFileSync, placed, [path, ...args])) as typeof fs.readFileSync);
    await expect(bootstrap(["--run", writeReceipt()])).rejects.toThrow("bootstrap_source_pin_mismatch"); expect(calls.factory).not.toHaveBeenCalled();
  });

  it.each(["scripts/blsh/nativeProcessCaptureRunner", "scripts/blsh/nativeProcessCaptureAdapter", "scripts/blsh/nativeProcessCapturePreparation", "lib/nst/client"])("rejects a JS shadow of pinned source %s before any adapter call", async relative => {
    calls.resolve.mockImplementation((target: string) => target === join(WEB, relative) ? `${target}.js` : runtimeResolve(target));
    await expect(bootstrap(["--run", writeReceipt()])).rejects.toThrow("bootstrap_source_resolution_mismatch");
    expect(calls.factory).not.toHaveBeenCalled(); expect(calls.runner).not.toHaveBeenCalled(); expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects an existing output before adapter construction", async () => {
    vi.mocked(fs.lstatSync).mockImplementation(((path: fs.PathLike, ...args: unknown[]) =>
      path === OUTPUT ? placed.lstatSync(directory) : Reflect.apply(placed.lstatSync, placed, [path, ...args])) as typeof fs.lstatSync);
    await expect(bootstrap(["--run", writeReceipt()])).rejects.toThrow("bootstrap_output_exists"); expect(calls.factory).not.toHaveBeenCalled();
  });

  it.each(["public", "symlink", "oversize"])("rejects %s authorization files", async kind => {
    let path = writeReceipt();
    if (kind === "public") fs.chmodSync(path, 0o644);
    if (kind === "oversize") fs.writeFileSync(path, "x".repeat(16_385));
    if (kind === "symlink") { const link = join(directory, "linked.json"); fs.symlinkSync(path, link); path = link; }
    await expect(bootstrap(["--run", path])).rejects.toThrow(); expect(calls.factory).not.toHaveBeenCalled();
  });

  it("sanitizes runner failure and never retries it", async () => {
    calls.runner.mockRejectedValueOnce(new Error("synthetic sensitive upstream failure"));
    const approved = writeReceipt();
    await expect(bootstrap(["--run", approved])).rejects.toThrow("bootstrap_capture_failed_preserve_packet_no_retry");
    await expect(bootstrap(["--run", approved])).rejects.toThrow("bootstrap_already_attempted"); expect(calls.runner).toHaveBeenCalledTimes(1);
  });

  it("rechecks the start window after adapter construction before runner dispatch", async () => {
    calls.factory.mockImplementationOnce(() => { vi.setSystemTime("2026-11-17T14:06:00.000Z"); return { synthetic: true }; });
    await expect(bootstrap(["--run", writeReceipt()])).rejects.toThrow("bootstrap_capture_failed_preserve_packet_no_retry"); expect(calls.runner).not.toHaveBeenCalled();
  });
});
