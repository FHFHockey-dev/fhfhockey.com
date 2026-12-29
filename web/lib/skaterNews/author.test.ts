import { afterEach, expect, it, vi } from "vitest";
import { verifiedSkaterAuthors } from "./author.server";

const id = "2138863033512886274";
const source = "https://x.com/fixturebeat/status/" + id;
const permalink = "https://twitter.com/i/web/status/" + id;
const key = "2027-01-01:52:2026020999:" + id + ":no-quoted-tweet:lineup:accepted";
const a = { source_table: "lines_ccc", source_row_key: key, tweet_id: id, source_handle: "FixtureBeat", source_url: source, tweet_url: permalink };
const b = { ...a, source_table: "line_source_snapshots", source_row_key: "fixture:" + key };
const capture = { capture_key: key, tweet_id: id, source_handle: "fixturebeat", source_url: source, tweet_url: permalink,
  wrapper_status: "success", wrapper_id: id, wrapper_url: source, wrapper_author: "FixtureBeat" };
const other = { ...capture, capture_key: b.source_row_key };

function client(reply: (table: string) => unknown) {
  const read = vi.fn((table: string, columns: string, field: string, keys: string[], signal: AbortSignal) => reply(table));
  return { read, from: (table: string) => ({
    select: (columns: string) => ({
      in: (field: string, keys: string[]) => ({
        abortSignal: (signal: AbortSignal) => read(table, columns, field, keys, signal),
      }),
    }),
  }) };
}

afterEach(() => vi.useRealTimers());

it("requests only the four wrapper fields and five capture fields once per populated table", async () => {
  const db = client(() => ({ data: [capture] }));
  const ok = await verifiedSkaterAuthors(db, [a]);
  expect(ok.has(a)).toBe(true);
  expect(db.read).toHaveBeenCalledTimes(1);
  expect(db.read).toHaveBeenCalledWith("lines_ccc", "capture_key,tweet_id,source_url,tweet_url,source_handle,wrapper_status:raw_payload->linesCccOembed->wrapper->status,wrapper_id:raw_payload->linesCccOembed->wrapper->tweetId,wrapper_url:raw_payload->linesCccOembed->wrapper->sourceTweetUrl,wrapper_author:raw_payload->linesCccOembed->wrapper->authorHandle", "capture_key", [key], expect.any(AbortSignal));
});

it("rejects a missing or ambiguous key, a fallback handle and any independent contradiction", async () => {
  for (const data of [[], [capture, capture], [other], ...[
    { wrapper_status: "failed" }, { wrapper_id: id + "1" }, { wrapper_author: null }, { wrapper_author: "other" },
    { wrapper_url: permalink }, { wrapper_url: source + "1" }, { tweet_id: id + "1" }, { source_handle: "other" },
    { source_handle: null }, { source_url: source.replace("fixturebeat", "other") }, { tweet_url: permalink + "1" },
  ].map(change => [{ ...capture, ...change }])]) {
    expect((await verifiedSkaterAuthors(client(() => ({ data })), [a])).size).toBe(0);
  }
  const db = client(() => ({ data: [capture] }));
  const invalid = ["lines_ccc_ifttt_events", "line_source_ifttt_events", null].map(source_table => ({ ...a, source_table }));
  expect((await verifiedSkaterAuthors(db, [...invalid, { ...a, source_row_key: null }])).size).toBe(0);
  expect(db.read).not.toHaveBeenCalled();
});

it.each(["error", "throws", "late"])("uses the other table under a single deadline when one is %s", async mode => {
  vi.useFakeTimers();
  const db = client(table => {
    if (table === "line_source_snapshots") return { data: [other] };
    if (mode === "throws") throw Error("synthetic failure");
    if (mode === "late") return new Promise(() => {});
    return { error: new Error("failed"), data: [capture] };
  });
  const result = verifiedSkaterAuthors(db, [a, b]);
  await vi.advanceTimersByTimeAsync(1200);
  expect([...await result]).toEqual([b]);
  expect(db.read).toHaveBeenCalledTimes(2);
  const first = db.read.mock.calls[0]![4];
  expect(db.read.mock.calls[1]![4]).toBe(first);
  if (mode === "late") expect(first.aborted).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});
