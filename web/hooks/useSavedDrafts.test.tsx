import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "crypto";

const getSession = vi.hoisted(() => vi.fn()); const onAuthStateChange = vi.hoisted(() => vi.fn());
vi.mock("lib/supabase/client", () => ({ default: { auth: { getSession, onAuthStateChange } } }));
import { useSavedDrafts } from "./useSavedDrafts";

const rows = [{ player: "A" }, { player: "B" }]; const bytes = new TextEncoder().encode(JSON.stringify(rows)); const hash = createHash("sha256").update(bytes).digest("hex");
const snapshot: any = { settings: {}, picks: [], keepers: [], trades: [], team: {}, sourceWeights: {}, importMappings: [], favorites: [], notes: [], tiers: {}, recommendationPreferences: {} };
const imported = { name: "My CSV", sourceId: "custom_csv_1", mapping: [{ original: "Player", standardized: "name", selected: true }], rows };
const detail = { id: "draft", name: "Draft", status: "active", lockVersion: 1, updatedAt: "2026-01-01", snapshot, privateImports: [{ id: "import", name: "My CSV", mapping: { sourceId: "custom_csv_1", headers: imported.mapping } }] };
function json(data: unknown, ok = true, status = 200) { return { ok, status, headers: new Headers(), json: async () => data }; }
function binary(part: Uint8Array, ordinal: number) { const split = Math.ceil(bytes.length / 2); return { ok: true, headers: new Headers({ "X-Draft-Pro-Total-Chunks": "2", "X-Draft-Pro-Total-Bytes": String(bytes.byteLength), "X-Draft-Pro-SHA256": hash, "X-Draft-Pro-Row-Count": "2" }), arrayBuffer: async () => part.slice(ordinal ? split : 0, ordinal ? part.length : split).buffer }; }

describe("useSavedDrafts", () => {
  beforeEach(() => { getSession.mockResolvedValue({ data: { session: { access_token: "token", user: { id: "user-1" } } } }); onAuthStateChange.mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } }); });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });
  it("reassembles a two-chunk private import into bookmark-compatible source data", async () => {
    vi.stubGlobal("fetch", vi.fn((url: string) => Promise.resolve(url.includes("?ordinal=") ? binary(bytes, Number(url.at(-1))) : json({ data: url.endsWith("/draft") ? detail : [] }))));
    const { result } = renderHook(() => useSavedDrafts()); await act(async () => { await result.current.open("draft"); });
    expect(result.current.opened?.privateImports[0]).toMatchObject({ id: "import", sourceId: "custom_csv_1", name: "My CSV", mapping: imported.mapping, rows });
  });
  it("can preview a draft without replacing the currently opened draft", async () => {
    vi.stubGlobal("fetch", vi.fn((url: string) => Promise.resolve(url.includes("/api/v1/account/draft-pro/drafts/") ? json({ data: { ...detail, id: url.includes("other") ? "other" : "draft", privateImports: [] } }) : json({ data: [] }))));
    const { result } = renderHook(() => useSavedDrafts());
    await act(async () => { await result.current.open("draft"); });
    await act(async () => { await result.current.open("other", false); });
    expect(result.current.opened?.id).toBe("draft");
  });
  it("uploads normalized rows in bounded chunks, stages them, then commits the same attempt key", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url === "/api/v1/account/draft-pro/drafts") return Promise.resolve(json({ data: init?.method === "POST" ? { id: "draft", name: "Draft", status: "active", lockVersion: 1, updatedAt: "now" } : [] }, true, init?.method === "POST" ? 201 : 200));
      if (url === "/api/v1/account/draft-pro/private-imports") return Promise.resolve(json({ data: { status: "ready", upload: { upload_id: "upload-1", storage_prefix: "prefix" } } }, true, 201));
      if (url.includes("/chunks/")) return Promise.resolve(json({ data: { path: "prefix/0" } }, true, 201));
      if (url.endsWith("/stage")) return Promise.resolve(json({ data: { importId: "upload-1" } }, true, 201));
      if (url.endsWith("/draft")) return Promise.resolve(json({ data: detail }));
      throw new Error(`Unexpected ${url}`);
    }));
    const { result } = renderHook(() => useSavedDrafts()); await act(async () => { await result.current.saveNow(null, { name: "Draft", snapshot, accountSaveConsent: true, privateImports: [imported] }); });
    const begin = calls.find((call) => call.url === "/api/v1/account/draft-pro/private-imports")!; const commit = calls.find((call) => call.url === "/api/v1/account/draft-pro/drafts" && call.init?.method === "POST")!;
    const beginBody = JSON.parse(String(begin.init?.body)); const commitBody = JSON.parse(String(commit.init?.body));
    expect(beginBody).toMatchObject({ attemptKey: expect.any(String), mapping: { sourceId: "custom_csv_1", headers: imported.mapping } });
    expect(commitBody).toMatchObject({ attemptKey: beginBody.attemptKey, importIds: [] }); expect(JSON.stringify(commitBody)).not.toContain("player");
    const uploadCall = calls.find((call) => call.url.includes("/chunks/"))!; expect(new Uint8Array(uploadCall.init?.body as Uint8Array).byteLength).toBeLessThanOrEqual(750 * 1024);
    expect(result.current.opened?.id).toBe("draft");
  });
  it("keeps local hook state and exposes a persistent error when private upload fails", async () => {
    vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => Promise.resolve(url === "/api/v1/account/draft-pro/drafts" && !init?.method ? json({ data: [] }) : url === "/api/v1/account/draft-pro/private-imports" ? json({ error: { message: "quota" } }, false, 400) : json({ data: [] }))));
    const { result } = renderHook(() => useSavedDrafts()); await act(async () => { await expect(result.current.saveNow(null, { name: "Draft", snapshot, accountSaveConsent: true, privateImports: [imported] })).rejects.toThrow("quota"); });
    expect(result.current.opened).toBeNull(); expect(result.current.status).toBe("error"); expect(result.current.error).toBe("quota");
  });
  it("surfaces a final save conflict with reload/save-as state", async () => {
    vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => Promise.resolve(url === "/api/v1/account/draft-pro/drafts" && !init?.method ? json({ data: [] }) : url === "/api/v1/account/draft-pro/drafts/draft" ? json({ data: { current: { id: "draft", name: "Elsewhere", status: "active", lockVersion: 2, updatedAt: "now" } } }, false, 409) : json({ data: [] }))));
    const { result } = renderHook(() => useSavedDrafts()); await act(async () => { await expect(result.current.saveNow("draft", { name: "Draft", snapshot, expectedVersion: 1, accountSaveConsent: true })).rejects.toThrow("changed elsewhere"); });
    expect(result.current.conflict?.current?.lockVersion).toBe(2); expect(result.current.status).toBe("error");
  });
  it("does not start an upload without explicit consent", async () => {
    const fetchMock = vi.fn((..._args: Parameters<typeof fetch>) => Promise.resolve(json({ data: [] }))); vi.stubGlobal("fetch", fetchMock);
    const { result } = renderHook(() => useSavedDrafts()); await expect(result.current.saveNow(null, { name: "Draft", snapshot, accountSaveConsent: false, privateImports: [imported] })).rejects.toThrow("Confirm saving");
    expect(fetchMock.mock.calls.map(([url]) => url)).not.toContain("/api/v1/account/draft-pro/private-imports");
  });
  it("retains an unchanged opened import despite JSONB key ordering without requiring consent", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => { calls.push({ url, init }); if (url.includes("?ordinal=")) return Promise.resolve(binary(bytes, Number(url.at(-1)))); if (url.endsWith("/draft")) return Promise.resolve(json({ data: detail })); if (url === "/api/v1/account/draft-pro/drafts/draft") return Promise.resolve(json({ data: { ...detail, lockVersion: 2 } })); return Promise.resolve(json({ data: [] })); }));
    const { result } = renderHook(() => useSavedDrafts()); await act(async () => { const loaded = await result.current.open("draft"); const reordered = { ...loaded.privateImports[0], mapping: [{ original: "Player", selected: true, standardized: "name" }] }; await result.current.saveNow("draft", { name: "Draft", snapshot, accountSaveConsent: false, privateImports: [reordered] }); });
    expect(calls.some((call) => call.url === "/api/v1/account/draft-pro/private-imports")).toBe(false);
    const commit = calls.find((call) => call.url === "/api/v1/account/draft-pro/drafts/draft" && call.init?.method === "PUT"); expect(JSON.parse(String(commit?.init?.body)).importIds).toEqual(["import"]);
  });
  it("uses the latest lock version for queued saves", async () => {
    const versions: number[] = []; let detailVersion = 1;
    vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => { if (url.includes("?ordinal=")) return Promise.resolve(binary(bytes, Number(url.at(-1)))); if (url.endsWith("/draft") && init?.method !== "PUT") return Promise.resolve(json({ data: { ...detail, lockVersion: detailVersion } })); if (url === "/api/v1/account/draft-pro/drafts/draft") { versions.push(JSON.parse(String(init?.body)).expectedVersion); detailVersion += 1; return Promise.resolve(json({ data: { id: "draft", name: "Draft", status: "active", lockVersion: detailVersion, updatedAt: "now" } })); } return Promise.resolve(json({ data: [] })); }));
    const { result } = renderHook(() => useSavedDrafts()); await act(async () => { const loaded = await result.current.open("draft"); await Promise.all([result.current.saveNow("draft", { name: "Draft", snapshot, accountSaveConsent: false, privateImports: loaded.privateImports }), result.current.saveNow("draft", { name: "Draft", snapshot, accountSaveConsent: false, privateImports: loaded.privateImports })]); });
    expect(versions).toEqual([1, 2]);
  });
  it("verifies a recovered staged upload without sending its chunks again", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => { calls.push(url); if (url === "/api/v1/account/draft-pro/private-imports") return Promise.resolve(json({ data: { status: "ready", upload: { upload_id: "upload-1", storage_prefix: "prefix", status: "staged" } } }, true, 201)); if (url.endsWith("/stage")) return Promise.resolve(json({ data: { importId: "upload-1" } }, true, 201)); if (url === "/api/v1/account/draft-pro/drafts" && init?.method === "POST") return Promise.resolve(json({ data: { id: "draft", name: "Draft", status: "active", lockVersion: 1, updatedAt: "now" } }, true, 201)); if (url.endsWith("/draft")) return Promise.resolve(json({ data: detail })); return Promise.resolve(json({ data: [] })); }));
    const { result } = renderHook(() => useSavedDrafts()); await act(async () => { await result.current.saveNow(null, { name: "Draft", snapshot, accountSaveConsent: true, privateImports: [imported] }); });
    expect(calls.some((url) => url.includes("/chunks/"))).toBe(false); expect(calls.some((url) => url.endsWith("/stage"))).toBe(true);
  });
  it("recovers a lost begin response with the same attempt key and no duplicate chunks", async () => {
    const bodies: any[] = []; let begins = 0;
    vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => { if (url === "/api/v1/account/draft-pro/private-imports") { bodies.push(JSON.parse(String(init?.body))); begins += 1; return begins === 1 ? Promise.reject(new Error("lost")) : Promise.resolve(json({ data: { status: "ready", upload: { upload_id: "u", storage_prefix: "p", status: "staged" } } }, true, 201)); } if (url.endsWith("/stage")) return Promise.resolve(json({ data: { importId: "u" } }, true, 201)); if (url === "/api/v1/account/draft-pro/drafts" && init?.method === "POST") return Promise.resolve(json({ data: { id: "draft", name: "Draft", status: "active", lockVersion: 1, updatedAt: "now" } }, true, 201)); if (url.endsWith("/draft")) return Promise.resolve(json({ data: detail })); return Promise.resolve(json({ data: [] })); }));
    const { result } = renderHook(() => useSavedDrafts()); const options = { name: "Draft", snapshot, accountSaveConsent: true, privateImports: [imported] }; await expect(result.current.saveNow(null, options)).rejects.toThrow("lost"); await act(async () => { await result.current.saveNow(null, options); });
    expect(bodies).toHaveLength(2); expect(bodies[1].attemptKey).toBe(bodies[0].attemptKey);
  });
  it("recovers a lost stage response without uploading chunks twice", async () => {
    const bodies: any[] = []; let stages = 0; let begins = 0; let chunks = 0;
    vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => { if (url === "/api/v1/account/draft-pro/private-imports") { bodies.push(JSON.parse(String(init?.body))); begins += 1; return Promise.resolve(json({ data: { status: "ready", upload: { upload_id: "u", storage_prefix: "p", status: begins === 1 ? "uploading" : "staged" } } }, true, 201)); } if (url.includes("/chunks/")) { chunks += 1; return Promise.resolve(json({ data: { path: "p/0" } }, true, 201)); } if (url.endsWith("/stage")) { stages += 1; return stages === 1 ? Promise.reject(new Error("lost stage")) : Promise.resolve(json({ data: { importId: "u" } }, true, 201)); } if (url === "/api/v1/account/draft-pro/drafts" && init?.method === "POST") return Promise.resolve(json({ data: { id: "draft", name: "Draft", status: "active", lockVersion: 1, updatedAt: "now" } }, true, 201)); if (url.endsWith("/draft")) return Promise.resolve(json({ data: detail })); return Promise.resolve(json({ data: [] })); }));
    const { result } = renderHook(() => useSavedDrafts()); const options = { name: "Draft", snapshot, accountSaveConsent: true, privateImports: [imported] }; await expect(result.current.saveNow(null, options)).rejects.toThrow("lost stage"); await act(async () => { await result.current.saveNow(null, options); });
    expect(bodies[1].attemptKey).toBe(bodies[0].attemptKey); expect(chunks).toBe(1);
  });
  it("does not let a stale save replace a newly opened draft", async () => {
    let resolveSave!: (value: unknown) => void; const pendingSave = new Promise((resolve) => { resolveSave = resolve; });
    vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => { if (url === "/api/v1/account/draft-pro/drafts" && init?.method === "POST") return pendingSave; if (url.endsWith("/other")) return Promise.resolve(json({ data: { ...detail, id: "other", privateImports: [] } })); return Promise.resolve(json({ data: [] })); }));
    const { result } = renderHook(() => useSavedDrafts()); const saving = expect(result.current.saveNow(null, { name: "Draft", snapshot, accountSaveConsent: true })).rejects.toThrow("cancelled");
    await act(async () => { await result.current.open("other"); }); resolveSave(json({ data: { id: "draft", name: "Draft", status: "active", lockVersion: 1, updatedAt: "now" } }, true, 201)); await saving;
    expect(result.current.opened?.id).toBe("other");
  });
  it.each(["switch", "refresh"])("ignores a delayed initial session after a newer account event: %s", async (event) => {
    let resolveInitial!: (value: unknown) => void;
    getSession.mockResolvedValueOnce({ data: { session: { access_token: "token", user: { id: "user-1" } } } });
    getSession.mockImplementationOnce(() => new Promise((resolve) => { resolveInitial = resolve; }));
    vi.stubGlobal("fetch", vi.fn((url: string) => Promise.resolve(json({ data: url.endsWith("/draft") ? { ...detail, privateImports: [] } : [] }))));
    const { result } = renderHook(() => useSavedDrafts());
    const auth = onAuthStateChange.mock.calls[0][0] as (event: string, session: unknown) => void;
    getSession.mockResolvedValue({ data: { session: { access_token: "token-2", user: { id: "user-2" } } } });
    await act(async () => { auth("SIGNED_IN", { user: { id: "user-2" } }); });
    await act(async () => { resolveInitial({ data: { session: { access_token: "old-token", user: { id: "user-1" } } } }); });
    await act(async () => { await result.current.open("draft"); });
    await act(async () => { auth(event === "switch" ? "SIGNED_IN" : "TOKEN_REFRESHED", { user: { id: event === "switch" ? "user-1" : "user-2" } }); });
    expect(result.current.opened?.id ?? null).toBe(event === "switch" ? null : "draft");
  });
  it("keeps the opened draft through a same-account token refresh", async () => {
    vi.stubGlobal("fetch", vi.fn((url: string) => Promise.resolve(json({ data: url.endsWith("/draft") ? { ...detail, privateImports: [] } : [] }))));
    const { result } = renderHook(() => useSavedDrafts()); await act(async () => { await result.current.open("draft"); });
    await act(async () => { (onAuthStateChange.mock.calls[0][0] as (event: string, session: unknown) => void)("TOKEN_REFRESHED", { user: { id: "user-1" } }); });
    expect(result.current.opened?.id).toBe("draft");
  });
  it("clears prior account cloud names when an account switch refresh fails", async () => {
    let failRefresh = false;
    vi.stubGlobal("fetch", vi.fn((url: string) => Promise.resolve(url.endsWith("/draft") ? json({ data: { ...detail, privateImports: [] } }) : failRefresh ? json({ error: { message: "unavailable" } }, false, 503) : json({ data: [{ id: "draft", name: "Account A", status: "active", lockVersion: 1, updatedAt: "now" }] }))));
    const { result } = renderHook(() => useSavedDrafts()); await act(async () => { await Promise.resolve(); await result.current.open("draft"); }); failRefresh = true;
    await act(async () => { (onAuthStateChange.mock.calls[0][0] as (event: string, session: unknown) => void)("SIGNED_OUT", null); await Promise.resolve(); });
    expect(result.current.drafts).toEqual([]); expect(result.current.opened).toBeNull(); expect(result.current.status).toBe("error");
  });
  it("keeps the current draft and exposes an error when opening another draft fails", async () => {
    let unavailable = false;
    vi.stubGlobal("fetch", vi.fn((url: string) => Promise.resolve(url.endsWith("/other") && unavailable ? json({ error: { message: "unavailable" } }, false, 404) : json({ data: url.endsWith("/draft") ? { ...detail, privateImports: [] } : [] }))));
    const { result } = renderHook(() => useSavedDrafts()); await act(async () => { await result.current.open("draft"); }); unavailable = true;
    await act(async () => { await expect(result.current.open("other")).rejects.toThrow("unavailable"); });
    expect(result.current.opened?.id).toBe("draft"); expect(result.current.status).toBe("error"); expect(result.current.error).toBe("unavailable");
  });
  it("cancels a pending autosave when deleting the opened draft", async () => {
    vi.useFakeTimers(); const calls: Array<{ url: string; init?: RequestInit }> = [];
    vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => { calls.push({ url, init }); if (url.endsWith("/draft") && init?.method === "DELETE") return Promise.resolve(json({ data: undefined })); return Promise.resolve(json({ data: url.endsWith("/draft") ? { ...detail, privateImports: [] } : [] })); }));
    const { result } = renderHook(() => useSavedDrafts()); const pending = result.current.autosave("draft", { name: "Draft", snapshot, accountSaveConsent: true }).catch((cause) => cause); await act(async () => { await result.current.open("draft"); await result.current.remove("draft", 1); vi.advanceTimersByTime(2_000); }); await expect(pending).resolves.toMatchObject({ message: expect.stringMatching(/cancelled/) });
    expect(calls.some((call) => call.url.endsWith("/draft") && call.init?.method === "PUT")).toBe(false); vi.useRealTimers();
  });
  it("cancels an older debounce before an explicit save can commit newer local work", async () => {
    vi.useFakeTimers(); const puts: RequestInit[] = [];
    vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => { if (url.endsWith("/draft") && init?.method === "PUT") { puts.push(init); return Promise.resolve(json({ data: { ...detail, lockVersion: 2, privateImports: [] } })); } return Promise.resolve(json({ data: url.endsWith("/draft") ? { ...detail, privateImports: [] } : [] })); }));
    const { result } = renderHook(() => useSavedDrafts()); await act(async () => { await result.current.open("draft"); });
    const oldSnapshot = { ...snapshot, settings: { goalie: 1 } }; const newSnapshot = { ...snapshot, settings: { goalie: 3 } };
    const cancelled = result.current.autosave("draft", { name: "Draft", snapshot: oldSnapshot, accountSaveConsent: false }).catch((cause) => cause);
    await act(async () => { await result.current.saveNow("draft", { name: "Draft", snapshot: newSnapshot, accountSaveConsent: false }); vi.advanceTimersByTime(2_000); });
    await expect(cancelled).resolves.toMatchObject({ message: expect.stringMatching(/cancelled/) });
    expect(puts).toHaveLength(1); expect(JSON.parse(String(puts[0].body)).snapshot).toEqual(newSnapshot); vi.useRealTimers();
  });
  it("does not send a save with a new account token after session resolution", async () => {
    const fetchMock = vi.fn((..._args: Parameters<typeof fetch>) => Promise.resolve(json({ data: [] }))); vi.stubGlobal("fetch", fetchMock);
    const { result } = renderHook(() => useSavedDrafts()); await act(async () => { await Promise.resolve(); });
    let resolveSession!: (value: unknown) => void; getSession.mockImplementationOnce(() => new Promise((resolve) => { resolveSession = resolve; }));
    const cancelled = expect(result.current.saveNow(null, { name: "Draft", snapshot, accountSaveConsent: true })).rejects.toThrow("cancelled");
    await act(async () => { for (let i = 0; i < 5; i += 1) await Promise.resolve(); (onAuthStateChange.mock.calls[0][0] as (event: string, session: unknown) => void)("SIGNED_OUT", null); resolveSession({ data: { session: { access_token: "new-token", user: { id: "user-2" } } } }); });
    await cancelled;
    expect(fetchMock.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === "POST" || (init as RequestInit | undefined)?.method === "PUT")).toBe(false);
  });
  it("cancels a pending open when the auth identity changes", async () => {
    let resolve!: (value: unknown) => void; const pending = new Promise((done) => { resolve = done; }); vi.stubGlobal("fetch", vi.fn((url: string) => url.endsWith("/draft") ? pending : Promise.resolve(json({ data: [] }))));
    const { result } = renderHook(() => useSavedDrafts()); const opening = result.current.open("draft"); (onAuthStateChange.mock.calls[0][0] as (event: string, session: null) => void)("SIGNED_OUT", null); resolve(json({ data: { ...detail, privateImports: [] } })); await expect(opening).rejects.toThrow("cancelled");
  });
  it("does not adopt a preview after the account identity changes", async () => {
    vi.stubGlobal("fetch", vi.fn((url: string) => Promise.resolve(json({ data: url.endsWith("/draft") ? { ...detail, privateImports: [] } : [] }))));
    const { result } = renderHook(() => useSavedDrafts()); let preview: Awaited<ReturnType<typeof result.current.openPreview>>;
    await act(async () => { preview = await result.current.openPreview("draft"); });
    await act(async () => { (onAuthStateChange.mock.calls[0][0] as (event: string, session: null) => void)("SIGNED_OUT", null); });
    const apply = vi.fn(() => true);
    expect(result.current.adopt(preview!, apply)).toBe(false);
    expect(apply).not.toHaveBeenCalled();
    expect(result.current.opened).toBeNull();
  });
});

// The stored session can change in another tab. Every request stays with the account this tab was opened for.
describe("useSavedDrafts with a changing session", () => {
  const person = (id: string, version = 1) => ({ access_token: `${id}-${version}`, user: { id } });
  let stored: ReturnType<typeof person> | null; let sent: Array<{ what: string; as: string }>; let beforeAnswer: (count: number) => void;
  const hear = (event: string) => act(async () => { (onAuthStateChange.mock.calls[0][0] as (event: string, session: unknown) => void)(event, stored); await Promise.resolve(); });
  const writes = () => sent.filter((call) => !call.what.startsWith("GET"));
  /** The accounts requests were made for since the hook was opened. */
  const people = () => [...new Set(sent.map((call) => call.as.split("-")[0]))];
  const bigImport = { ...imported, rows: Array.from({ length: 3 }, (_, index) => ({ player: String(index).repeat(700 * 1024) })) };
  const parts = Math.ceil(new TextEncoder().encode(JSON.stringify(bigImport.rows)).byteLength / (750 * 1024));
  const summary = { id: "draft", name: "Draft", status: "active", lockVersion: 2, updatedAt: "now" };
  const options = (more: object = {}) => ({ name: "Draft", snapshot, accountSaveConsent: true, ...more });
  const openHook = async () => { const view = renderHook(() => useSavedDrafts()); await act(async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); }); return view; };
  beforeEach(() => {
    stored = person("ann"); sent = []; beforeAnswer = () => undefined;
    getSession.mockImplementation(async () => ({ data: { session: stored } }));
    onAuthStateChange.mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } });
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      sent.push({ what: `${method} ${url.replace("/api/v1/account/draft-pro/", "")}`, as: String(new Headers(init?.headers).get("Authorization")).replace("Bearer ", "") });
      beforeAnswer(writes().length);
      if (url.endsWith("/private-imports")) return json({ data: { status: "ready", upload: { upload_id: "up", storage_prefix: "prefix" } } });
      if (url.includes("/chunks/")) return json({ data: { path: `prefix/${url.split("/").at(-1)}` } });
      if (url.endsWith("/stage")) return json({ data: { importId: "import" } });
      if (method === "GET") return json({ data: url.endsWith("/draft") ? { ...detail, privateImports: sent.some((call) => call.what.endsWith("/stage")) ? detail.privateImports : [] } : [] });
      return json({ data: summary });
    }));
  });
  afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

  it.each([
    ["a new save", (hook: any) => hook.saveNow(null, options())],
    ["a save of the opened draft", (hook: any) => hook.saveNow("draft", options())],
    ["a copy after a conflict", (hook: any) => hook.saveAsAnother(options(), "Copy")],
    ["a private import", (hook: any) => hook.saveNow(null, options({ privateImports: [imported] }))],
    ["a rename", (hook: any) => hook.rename("draft", "New", 1)],
    ["a duplicate", (hook: any) => hook.duplicate("draft", "Copy", 1)],
    ["a delete", (hook: any) => hook.remove("draft", 1)],
  ])("sends nothing for %s, says so, and keeps the opened draft", async (_label, action) => {
    const { result } = await openHook(); await act(async () => { await result.current.open("draft"); }); sent = [];
    stored = person("bob");
    await act(async () => { await expect(action(result.current)).rejects.toThrow("different account"); });
    expect(sent).toEqual([]);
    expect(result.current).toMatchObject({ status: "error", error: expect.stringContaining("nothing was changed"), opened: { id: "draft" } });
  });

  it("reads only for the tab's account", async () => {
    const { result } = await openHook(); sent = []; stored = person("bob");
    await act(async () => { await result.current.refresh(); await result.current.open("draft").catch(() => undefined); });
    expect([sent, result.current.opened]).toEqual([[], null]);
  });

  // One start, the parts, one finish, then the draft itself: the switch comes while each one is being answered.
  it.each(Array.from({ length: parts + 2 }, (_, index) => index + 1))("stops an upload in several parts when the switch comes during request %i", async (at) => {
    expect(parts).toBeGreaterThan(2);
    const { result } = await openHook(); beforeAnswer = (count) => { if (count === at) stored = person("bob"); };
    await act(async () => { await expect(result.current.saveNow(null, options({ privateImports: [bigImport] }))).rejects.toThrow("different account"); });
    expect([people(), writes().length]).toEqual([["ann"], at]);
    expect(result.current).toMatchObject({ status: "error", opened: null });
  });

  it("when the switch comes as the finished draft is being answered, does not claim that nothing was saved", async () => {
    const { result } = await openHook(); beforeAnswer = (count) => { if (count === 1) stored = person("bob"); };
    await act(async () => { await expect(result.current.saveNow(null, options())).rejects.toThrow("Your draft was saved, but"); });
    expect(people()).toEqual(["ann"]);
  });

  it("builds the next save on the accepted version, even if reading the saved draft back failed", async () => {
    const { result } = await openHook(); await act(async () => { await result.current.open("draft"); });
    beforeAnswer = (count) => { if (count === 1) stored = person("bob"); };
    await act(async () => { await expect(result.current.saveNow("draft", options())).rejects.toThrow("Your draft was saved, but"); });
    stored = person("ann"); beforeAnswer = () => undefined;
    await act(async () => { await result.current.saveNow("draft", options({ name: "Edited" })); });
    const versions = vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "PUT").map(([, init]) => JSON.parse(String(init?.body)).expectedVersion);
    expect(versions).toEqual([1, 2]);
  });

  it("sends no autosave when the switch comes while it is waiting", async () => {
    const { result } = await openHook(); await act(async () => { await result.current.open("draft"); }); sent = [];
    vi.useFakeTimers(); let refused: unknown;
    act(() => { result.current.autosave("draft", options()).catch((cause) => { refused = cause; }); });
    stored = person("bob");
    await act(async () => { await vi.advanceTimersByTimeAsync(2_500); });
    expect([sent, String(refused)]).toEqual([[], expect.stringContaining("different account")]);
    expect(result.current.opened?.id).toBe("draft");
  });

  it("there and back during an upload: saving again finishes the same attempt", async () => {
    const { result } = await openHook(); const save = () => result.current.saveNow(null, options({ privateImports: [bigImport] }));
    beforeAnswer = (count) => { if (count === 2) stored = person("bob"); };
    await act(async () => { await expect(save()).rejects.toThrow("different account"); });
    stored = person("ann"); beforeAnswer = () => undefined;
    await act(async () => { await save(); });
    expect([people(), result.current.status]).toEqual([["ann"], "saved"]);
    const keys = vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith("/private-imports")).map(([, init]) => JSON.parse(String(init?.body)).attemptKey);
    expect([keys.length, new Set(keys).size]).toEqual([2, 1]);
  });

  it("there and back, heard by this tab: the save that was running is dropped, not finished later", async () => {
    const { result } = await openHook(); let release!: () => void; const held = new Promise<void>((resolve) => { release = resolve; });
    const answer = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (url, init) => { const value = await answer(url, init); if (String(url).endsWith("/chunks/0")) await held; return value; });
    let outcome = ""; act(() => { result.current.saveNow(null, options({ privateImports: [bigImport] })).then(() => { outcome = "saved"; }, (cause) => { outcome = cause.message; }); });
    await act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });
    stored = person("bob"); await hear("SIGNED_IN"); stored = person("ann"); await hear("SIGNED_IN");
    const before = writes().length; await act(async () => { release(); for (let i = 0; i < 20; i += 1) await Promise.resolve(); });
    expect([outcome, writes().length]).toEqual(["Saved draft save was cancelled.", before]);
  });

  it("a renewed sign-in for the same person during an upload loses nothing", async () => {
    const { result } = await openHook(); await act(async () => { await result.current.open("draft"); });
    beforeAnswer = (count) => { if (count === 2) { stored = person("ann", 2); (onAuthStateChange.mock.calls[0][0] as (event: string, session: unknown) => void)("TOKEN_REFRESHED", stored); } };
    await act(async () => { await result.current.saveNow("draft", options({ privateImports: [bigImport] })); });
    expect(result.current).toMatchObject({ status: "saved", opened: { id: "draft", lockVersion: 2 } });
    expect(writes().map((call) => call.as)).toEqual(["ann-1", "ann-1", ...Array(parts + 1).fill("ann-2")]);
  });

  it("sends the session it checked", async () => {
    const { result } = await openHook(); sent = [];
    getSession.mockImplementation(async () => { const now = stored; stored = person("bob"); return { data: { session: now } }; });
    await act(async () => { await result.current.saveNow(null, options()).catch(() => undefined); });
    expect(sent).toEqual([{ what: "POST drafts", as: "ann-1" }]);
  });

  it("keeps the first account it read", async () => {
    getSession.mockImplementationOnce(async () => ({ data: { session: person("ann") } }));
    getSession.mockImplementationOnce(async () => ({ data: { session: person("bob") } }));
    stored = person("bob"); const { result } = await openHook(); sent = [];
    await act(async () => { await expect(result.current.saveNow(null, options())).rejects.toThrow("different account"); });
    expect(sent).toEqual([]);
  });

  it("a first read that finds nobody, as when the connection drops, does not lock later saves out", async () => {
    stored = null; const { result } = await openHook(); expect(result.current.error).toBe("Sign in to use Saved Drafts."); stored = person("ann");
    await act(async () => { await result.current.saveNow(null, options()); });
    expect([result.current.status, people()]).toEqual(["saved", ["ann"]]);
  });

  it("after a sign-out this tab heard, waits to hear of the next sign-in", async () => {
    const { result } = await openHook(); stored = null; await hear("SIGNED_OUT"); sent = []; stored = person("bob");
    await act(async () => { await expect(result.current.saveNow(null, options())).rejects.toThrow("Sign in to use Saved Drafts."); });
    expect(sent).toEqual([]);
    await hear("SIGNED_IN"); await act(async () => { await result.current.saveNow(null, options()); });
    expect(people()).toEqual(["bob"]);
  });

  it("a sign-out this tab has not heard of stops the save and keeps the opened draft", async () => {
    const { result } = await openHook(); await act(async () => { await result.current.open("draft"); }); sent = []; stored = null;
    await act(async () => { await expect(result.current.saveNow("draft", options())).rejects.toThrow("session expired"); });
    expect([sent, result.current.opened?.id]).toEqual([[], "draft"]);
  });

  describe("opened with the page's account", () => {
    const openFor = async (account: string | null) => { const view = renderHook(() => (useSavedDrafts as (account?: string | null) => ReturnType<typeof useSavedDrafts>)(account)); await act(async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); }); return view; };
    const refused = async (hook: ReturnType<typeof useSavedDrafts>) => { sent = []; await act(async () => { await expect(hook.saveNow(null, options())).rejects.toThrow("different account"); }); expect(sent).toEqual([]); };
    it("when the session changed just before", async () => { stored = person("bob"); const { result } = await openFor("ann"); expect(sent).toEqual([]); await refused(result.current); });
    it("when the session changes before its first event", async () => { const { result } = await openFor("ann"); stored = person("bob"); await hear("INITIAL_SESSION"); await refused(result.current); });
    it("when the first read finds nobody", async () => { stored = null; const { result } = await openFor("ann"); stored = person("bob"); await refused(result.current); });
    it("still follows a change this tab hears", async () => { const { result } = await openFor("ann"); stored = person("bob"); await hear("SIGNED_IN"); sent = []; await act(async () => { await result.current.saveNow(null, options()); }); expect(people()).toEqual(["bob"]); });
    it("loads a list that failed once the same account signs in again, and one that did not fail only once", async () => {
      stored = null; const { result } = await openFor("ann"); expect([sent, result.current.error]).toEqual([[], expect.stringContaining("session expired")]);
      stored = person("ann", 2); await hear("SIGNED_IN"); await act(async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); });
      expect(sent.map((call) => call.as)).toEqual(["ann-2"]); expect(result.current.error).toBeNull();
      sent = []; await hear("SIGNED_IN"); await hear("TOKEN_REFRESHED"); await act(async () => { for (let i = 0; i < 10; i += 1) await Promise.resolve(); }); expect(sent).toEqual([]);
    });
    it("without a page account, takes the first one found", async () => { const { result } = await openFor(null); await act(async () => { await result.current.saveNow(null, options()); }); expect(people()).toEqual(["ann"]); });
  });
});
