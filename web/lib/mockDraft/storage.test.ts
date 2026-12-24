import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MockSession } from "./contracts";
import { newSession } from "./engine";
import { pendingContributions, signedOutMockFor, putBackMock, storedSession, takeOverSignedOutMock, writeSession } from "./storage";

/** A small in-memory IndexedDB: one database, transactions that commit together or not at all. */
function fakeIndexedDB() {
  const saved = new Map<string, Map<string, unknown>>(); let failWrites = false;
  const request = (work: () => unknown) => { const r: any = {}; queueMicrotask(() => { r.result = work(); r.onsuccess?.(); }); return r; };
  const db = { objectStoreNames: { contains: (name: string) => saved.has(name) }, createObjectStore: (name: string) => saved.set(name, new Map()), close: () => undefined,
    transaction: () => {
      const draft = new Map([...saved].map(([name, rows]) => [name, new Map(rows)])), tx: any = { error: new Error("made up") };
      setTimeout(() => { if (failWrites) { tx.onabort?.(); return; } for (const [name, rows] of draft) saved.set(name, rows); tx.oncomplete?.(); }, 5);
      tx.objectStore = (name: string) => ({ get: (key: string) => request(() => structuredClone(draft.get(name)!.get(key))), getAll: () => request(() => [...draft.get(name)!.values()]), put: (value: unknown, key: string) => request(() => { draft.get(name)!.set(key, structuredClone(value)); }), delete: (key: string) => request(() => { draft.get(name)!.delete(key); }) });
      return tx;
    } };
  return { api: { open: () => { const r: any = { result: db }; queueMicrotask(() => { if (!saved.has("sessions")) r.onupgradeneeded?.(); r.onsuccess?.(); }); return r; } }, rows: () => saved.get("sessions")!, fail: (value: boolean) => { failWrites = value; } };
}
const mock = (id: string): MockSession => newSession({ season: "20262027", teamCount: 2, leagueType: "points", scoring: {}, goalieScoring: {}, roster: { C: 1 }, grouping: "split", userSeat: 0, seconds: 15, timeout: "autopick", tier: "free",
  bots: [{ personality: "BPA", variation: 0 }, { personality: "BPA", variation: 0 }] }, [1, 2, 3, 4].map(n => ({ id: String(n), name: `Sample ${n}`, team: "", positions: ["C"], value: n, adp: n, categories: {}, workload: null, workloadKind: null })), "seed", id, null, false);
let db: ReturnType<typeof fakeIndexedDB>;
beforeEach(() => { db = fakeIndexedDB(); vi.stubGlobal("indexedDB", db.api); });
afterEach(() => vi.unstubAllGlobals());
const id = async (person: string | null) => (await storedSession(person))?.id ?? null;

describe("one mock draft per person", () => {
  it("keeps each person's mock, and the signed-out one, apart", async () => {
    for (const [person, name] of [[null, "guest"], ["ann", "of-ann"], ["bob", "of-bob"]] as const) expect(await writeSession("tab", mock(name), false, person)).toBe(true);
    expect([await id(null), await id("ann"), await id("bob"), await id("cat")]).toEqual(["guest", "of-ann", "of-bob", null]);
  });
  it("finds a mock saved before mocks had a person, as the signed-out one", async () => {
    await writeSession("tab", mock("old"));
    expect([...db.rows().keys()]).toEqual(["active"]);
    expect([await signedOutMockFor("ann"), await id("ann")]).toEqual([true, null]);
  });
  it("moves it only when asked, whole, and never over the person's own", async () => {
    await writeSession("tab", mock("guest"));
    db.fail(true); expect(await takeOverSignedOutMock("ann")).toBe(false); db.fail(false);
    expect([await id(null), await id("ann")]).toEqual(["guest", null]);
    expect(await takeOverSignedOutMock("ann")).toBe(true);
    expect([await id(null), await id("ann")]).toEqual([null, "guest"]);
    await writeSession("tab", mock("second"));
    expect(await signedOutMockFor("ann")).toBe(false);
    await takeOverSignedOutMock("ann");
    expect([await id(null), await id("ann")]).toEqual(["second", "guest"]);
  });
  it("puts it back, says whether it moved, and never over a newer signed-out one", async () => {
    expect(await takeOverSignedOutMock("ann")).toBe(false);
    await writeSession("tab", mock("guest")); await takeOverSignedOutMock("ann");
    expect(await putBackMock("ann")).toBe(true); expect([await id(null), await id("ann")]).toEqual(["guest", null]);
    await takeOverSignedOutMock("ann"); await writeSession("tab", mock("newer"));
    expect(await putBackMock("ann")).toBe(false); expect([await id(null), await id("ann")]).toEqual(["newer", "guest"]);
  });
  it("doesn't count an empty record as a mock, and copes without a database", async () => {
    await writeSession("tab", null);
    expect(await signedOutMockFor("ann")).toBe(false);
    vi.stubGlobal("indexedDB", { open: () => { throw new Error("refused"); } });
    expect([await signedOutMockFor("ann"), await takeOverSignedOutMock("ann")]).toEqual([false, false]);
  });
  it("still sends finished picks only for the person named in them", async () => {
    await writeSession("tab", { ...mock("m1"), contributor: "ann", withdrawn: true } as MockSession, false, "ann");
    expect([(await pendingContributions("ann")).length, (await pendingContributions("bob")).length]).toEqual([1, 0]);
  });
});
