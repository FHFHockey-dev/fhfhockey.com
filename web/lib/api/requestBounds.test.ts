import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { parseBounded, withinRequestBounds } from "./requestBounds";

const bounds = { items: 5, values: 20 };

describe("withinRequestBounds", () => {
  it.each([
    ["a list at the limit", [1, 2, 3, 4, 5], true],
    ["a list past the limit", [1, 2, 3, 4, 5, 6], false],
    ["a nested list past the limit", { a: { b: [{ c: [1, 2, 3, 4, 5, 6] }] } }, false],
    ["many short lists past the total", Array.from({ length: 5 }, () => [1, 2, 3, 4]), false],
    ["many object keys past the total", Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`k${i}`, 1])), false],
    ["no body", undefined, true],
    ["text", "x".repeat(1000), true],
  ])("judges %s", (_, body, expected) => {
    expect(withinRequestBounds(body, bounds)).toBe(expected);
  });

  it("stops at the first excess instead of reading the rest", () => {
    const read = vi.fn(() => 1);
    const later = Object.defineProperty({}, "x", { enumerable: true, get: read });
    expect(withinRequestBounds([[1, 2, 3, 4, 5, 6], later].reverse(), bounds)).toBe(false);
    expect(withinRequestBounds({ first: [1, 2, 3, 4, 5, 6], later }, bounds)).toBe(false);
    expect(read).not.toHaveBeenCalled();
  });

  it("handles deep nesting without recursion", () => {
    let deep: unknown = 1;
    for (let i = 0; i < 100_000; i += 1) deep = [deep];
    expect(withinRequestBounds(deep, { items: 5, values: 200_000 })).toBe(false);
  });
});

describe("parseBounded", () => {
  const row = z.object({ id: z.string(), tags: z.array(z.string()).max(3000).optional() }).strict().refine((value) => value.id !== "bad", "Bad id.");
  const schema = z.object({
    name: z.string(),
    rows: z.array(row).max(5000).nullable(),
    stats: z.record(z.string().max(10), z.number()).optional(),
    either: z.discriminatedUnion("kind", [z.object({ kind: z.literal("a"), pairs: z.array(z.tuple([z.string(), z.number()])) }), z.object({ kind: z.literal("b") })]).optional(),
  }).strict().transform((value) => ({ ...value, seen: true }));
  const rows = (length: number, make: (i: number) => unknown = (i) => ({ id: String(i) })) => Array.from({ length }, (_, i) => make(i));
  const issues = (body: unknown) => { try { parseBounded(schema, body); return []; } catch (error) { return (error as z.ZodError).issues; } };

  it.each([
    ["small", { name: "n", rows: rows(2) }],
    ["large", { name: "n", rows: rows(5000), stats: { G: 1 }, either: { kind: "a", pairs: rows(3000, (i) => [String(i), i]) } }],
    ["empty parts", { name: "n", rows: null }],
  ])("returns exactly what the schema returns for a valid %s body", (_, body) => {
    expect(parseBounded(schema, body)).toEqual(schema.parse(body));
  });

  it.each([
    ["a wrong list item", { name: "n", rows: rows(4000, (i) => (i < 10 ? { id: "x" } : 0)) }],
    ["a failed item rule", { name: "n", rows: rows(4000, () => ({ id: "bad" })) }],
    ["a wrong nested item", { name: "n", rows: [{ id: "x", tags: rows(3000, () => 0) }] }],
    ["a wrong record value", { name: "n", rows: null, stats: Object.fromEntries(rows(4000, (i) => [`k${i}`, "x"]) as any) }],
    ["a wrong tuple", { name: "n", rows: null, either: { kind: "a", pairs: rows(3000, () => [0, 0]) } }],
    ["a list past its limit", { name: "n", rows: rows(5001) }],
    ["an unknown key", { name: "n", rows: rows(3000), extra: 1 }],
    ["a wrong type", { name: "n", rows: { a: rows(3000) } }],
    ["no object at all", rows(3000)],
  ])("reports the schema's own first problem, and only that one, for %s", (_, body) => {
    const full = schema.safeParse(body);
    expect(full.success).toBe(false);
    const found = issues(body);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ code: full.error!.issues[0].code, message: full.error!.issues[0].message, path: full.error!.issues[0].path });
  });
});
