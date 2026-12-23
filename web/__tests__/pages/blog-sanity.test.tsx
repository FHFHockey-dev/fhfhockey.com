import React from "react";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sources = vi.hoisted(() => ({ sanity: vi.fn(), substack: vi.fn() }));
vi.mock("lib/sanity/sanity.server", () => ({ getClient: () => ({ fetch: sources.sanity }) }));
vi.mock("lib/sanity/sanity", () => ({ urlFor: () => ({ url: () => "/chart.png" }) }));
vi.mock("lib/substack", () => ({ getSubstackPosts: sources.substack }));
vi.mock("next/image", () => ({ default: ({ fill, priority, unoptimized, ...props }: any) => React.createElement("img", props) }));
vi.mock("next/head", () => ({ default: ({ children }: any) => <>{children}</> }));
vi.mock("next/router", () => ({ useRouter: () => ({ isFallback: false }) }));
vi.mock("components/Comments", () => ({ default: () => null }));
vi.mock("components/CommentForm", () => ({ default: () => null }));

// Loaded fresh for each test: a build remembers that Sanity is down, and every test is its own build.
let Blog: any, Article: any, blogProps: any, articleProps: any, getStaticPaths: any;
const newBuild = async () => {
  vi.resetModules();
  ({ default: Blog, getStaticProps: blogProps } = await import("pages/blog"));
  ({ default: Article, getStaticPaths, getStaticProps: articleProps } = await import("pages/blog/[slug]"));
};

const doc = (slug: string) => ({ _id: `id-${slug}`, slug, title: `Title ${slug}`, summary: "Own", publishedAt: "2026-12-01T12:00:00Z", mainImage: null, topics: ["Strategy"], author: { _id: "a", name: "Tim" }, body: [{ _type: "block", _key: "k", style: "normal", markDefs: [], children: [{ _type: "span", _key: "s", text: `Body of ${slug}`, marks: [] }] }] });
const docs = [doc("one"), doc("two")];
const sub = { slug: "sub", title: "Substack story", summary: "S", publishedAt: "2026-12-20T12:00:00.000Z", author: "FHFH", imageUrl: "/x.png" };
/** Answers a single-article request with that article, and any list request with all of them. */
const works = () => sources.sanity.mockImplementation(async (_query: string, params?: { slug: string }) => params ? docs.find((entry) => entry.slug === params.slug) ?? null : docs);
const FAILURES: Array<[string, () => void]> = [
  ["a timeout", () => sources.sanity.mockRejectedValue(new Error("ESOCKETTIMEDOUT"))],
  ["a hang", () => { // Run the 10-second limit at once.
    const wait = globalThis.setTimeout; vi.spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms?: number) => wait(run, ms === 10_000 ? 0 : ms)) as any); sources.sanity.mockImplementation(() => new Promise(() => {})); }],
  ["a refused connection", () => sources.sanity.mockRejectedValue(new Error("connect ECONNREFUSED"))],
  ["a 500", () => sources.sanity.mockRejectedValue(Object.assign(new Error("Internal Server Error"), { statusCode: 500 }))],
  ["an answer of the wrong shape", () => sources.sanity.mockResolvedValue({ message: "maintenance" })],
];
let root: string, copy: string;
const building = () => vi.stubEnv("NEXT_PHASE", "phase-production-build");
const live = () => vi.stubEnv("NEXT_PHASE", "phase-production-server");
const goodBuild = async () => { building(); works(); sources.substack.mockResolvedValue([sub]); await getStaticPaths({}); await blogProps({}); };
const at = (time: string) => vi.setSystemTime(new Date(time));
const slugs = (result: any) => result.props.posts.map((post: any) => post.slug);
const paths = async () => { const result = await getStaticPaths({}); expect(result.fallback).toBe("blocking"); return result.paths.map((entry: any) => entry.params.slug); };
beforeEach(async () => {
  await newBuild();
  root = mkdtempSync(join(tmpdir(), "blog-sanity-")); copy = join(root, ".next/cache/fhfh/sanity-articles.json");
  vi.spyOn(process, "cwd").mockReturnValue(root); vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.useFakeTimers({ now: new Date("2026-12-22T15:00:00Z"), toFake: ["Date"] }); works(); sources.substack.mockResolvedValue([sub]);
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); sources.sanity.mockReset(); sources.substack.mockReset(); rmSync(root, { recursive: true, force: true }); });

describe.each(FAILURES)("Sanity down with %s", (_name, breakSanity) => {
  it("builds the blog from the saved list, dated, with Substack untouched", async () => {
    await goodBuild(); at("2026-12-24T15:00:00Z"); breakSanity();
    const result: any = await blogProps({});
    expect(slugs(result)).toEqual(["substack/sub", "one", "two"]); expect(result.revalidate).toBe(60);
    expect(result.props).toMatchObject({ sanity: { state: "stale", asOf: "2026-12-22T15:00:00.000Z" }, substack: { state: "fresh" } });
    render(<Blog {...result.props} />); expect(screen.getByText("FHFH articles as of December 22, 2026.")).toBeTruthy(); expect(screen.queryByText(/Substack posts/)).toBeNull();
  });
  it("builds every saved article and labels it", async () => {
    await goodBuild(); at("2026-12-24T15:00:00Z"); breakSanity();
    expect(await paths()).toEqual(["one", "two"]);
    const result: any = await articleProps({ params: { slug: "two" } });
    expect(result.props.post).toMatchObject({ title: "Title two", savedAt: "2026-12-22T15:00:00.000Z" });
    render(<Article {...result.props} />); expect(screen.getByText("Body of two")).toBeTruthy(); expect(screen.getByText("Saved copy from December 22, 2026.")).toBeTruthy();
  });
  it("builds without a saved copy, says so, and builds no articles ahead", async () => {
    building(); breakSanity(); expect(await paths()).toEqual([]);
    const result: any = await blogProps({});
    expect(slugs(result)).toEqual(["substack/sub"]); expect(result.props.sanity).toEqual({ state: "unavailable" });
    render(<Blog {...result.props} />); expect(screen.getByText("FHFH articles couldn't be loaded right now.")).toBeTruthy();
  });
  it("fails live refreshes, so the last good pages stay, and never says not found", async () => {
    await goodBuild(); live(); breakSanity();
    await expect(blogProps({})).rejects.toThrow(); await expect(articleProps({ params: { slug: "one" } })).rejects.toThrow();
  });
});

describe("one source or both", () => {
  it("Sanity works, one article fails partway through the build: only that article is a saved copy", async () => {
    await goodBuild();
    sources.sanity.mockImplementation(async (_query: string, params?: { slug: string }) => { if (params?.slug === "two") throw new Error("down"); return params ? docs[0] : docs; });
    expect(((await articleProps({ params: { slug: "one" } })) as any).props.post.savedAt).toBeUndefined();
    expect(((await articleProps({ params: { slug: "two" } })) as any).props.post.savedAt).toBe("2026-12-22T15:00:00.000Z");
  });
  it("Substack down: our own articles stay fresh", async () => {
    await goodBuild(); sources.substack.mockRejectedValue(new Error("down"));
    expect(((await blogProps({})) as any).props).toMatchObject({ sanity: { state: "fresh" }, substack: { state: "stale" } });
  });
  it("both down with copies: both lists, both dates", async () => {
    await goodBuild(); FAILURES[0][1](); sources.substack.mockRejectedValue(new Error("down"));
    const result: any = await blogProps({}); expect(slugs(result)).toEqual(["substack/sub", "one", "two"]);
    render(<Blog {...result.props} />); expect(screen.getByText("FHFH articles as of December 22, 2026.")).toBeTruthy(); expect(screen.getByText("Substack posts as of December 22, 2026.")).toBeTruthy();
  });
  it("both down without copies: says both failed, never that nothing is published", async () => {
    building(); FAILURES[0][1](); sources.substack.mockRejectedValue(new Error("down"));
    const result: any = await blogProps({}); expect(slugs(result)).toEqual([]);
    render(<Blog {...result.props} />); expect(screen.queryByText("No articles published yet.")).toBeNull();
    expect(screen.getByText("FHFH articles couldn't be loaded right now.")).toBeTruthy(); expect(screen.getByText("Substack posts couldn't be loaded right now.")).toBeTruthy();
  });
  it("each source recovers alone on a live refresh", async () => {
    building(); FAILURES[0][1](); sources.substack.mockRejectedValue(new Error("down")); await blogProps({});
    live(); works(); await expect(blogProps({})).rejects.toThrow("down");
    sources.substack.mockResolvedValue([sub]); const result: any = await blogProps({});
    expect(result.props).toMatchObject({ sanity: { state: "fresh" }, substack: { state: "fresh" } }); expect(result.revalidate).toBe(300);
    expect(((await articleProps({ params: { slug: "one" } })) as any).props.post.savedAt).toBeUndefined();
  });
});

describe("once Sanity stops answering during a build", () => {
  const asked = () => sources.sanity.mock.calls.length;
  it.each([FAILURES[0], FAILURES[1], FAILURES[2]])("after %s, the rest of that build uses saved copies at once and says so", async (_name, breakSanity) => {
    await goodBuild(); await newBuild(); breakSanity(); sources.sanity.mockClear();
    expect(await paths()).toEqual(["one", "two"]); expect(asked()).toBe(1);
    const article: any = await articleProps({ params: { slug: "one" } }); const list: any = await blogProps({});
    expect(article.props.post.savedAt).toBeTruthy(); expect(list.props.sanity.state).toBe("stale"); expect(asked()).toBe(1);
    expect(vi.mocked(console.warn).mock.calls.filter(([text]) => /Sanity stopped answering.*rest of this build/.test(String(text)))).toHaveLength(1);
  });
  it("keeps asking after an error Sanity itself sent, which costs no wait", async () => {
    await goodBuild(); await newBuild(); FAILURES[3][1](); sources.sanity.mockClear();
    await paths(); await articleProps({ params: { slug: "one" } }); expect(asked()).toBeGreaterThan(1);
  });
  it("still asks every time on the live site", async () => {
    live(); FAILURES[2][1](); sources.sanity.mockClear();
    await expect(articleProps({ params: { slug: "one" } })).rejects.toThrow(); await expect(articleProps({ params: { slug: "one" } })).rejects.toThrow(); expect(asked()).toBe(2);
    works(); expect(((await articleProps({ params: { slug: "one" } })) as any).props.post.title).toBe("Title one");
  });
  it("asks again in the next build", async () => {
    await goodBuild(); await newBuild(); FAILURES[2][1](); await paths();
    await newBuild(); works(); expect(((await blogProps({})) as any).props.sanity).toEqual({ state: "fresh" });
  });
});

describe("limits of the saved copy", () => {
  it("after 14 days is used for the list but not for full articles", async () => {
    await goodBuild(); FAILURES[0][1]();
    at("2027-01-05T14:59:00Z"); expect(await paths()).toEqual(["one", "two"]);
    at("2027-01-05T15:01:00Z"); expect(await paths()).toEqual([]);
    await expect(articleProps({ params: { slug: "one" } })).rejects.toThrow();
    expect(((await blogProps({})) as any).props.sanity.state).toBe("stale");
  });
  it.each([["cut off", '{"savedAt":"2026-12-20T15:00'], ["empty", '{"savedAt":"2026-12-20T15:00:00.000Z","posts":[]}'], ["missing titles", '{"savedAt":"2026-12-20T15:00:00.000Z","posts":[{"slug":"x"}]}']])("ignores a copy that is %s", async (_name, text) => {
    building(); mkdirSync(dirname(copy), { recursive: true }); writeFileSync(copy, text); FAILURES[0][1]();
    expect(await paths()).toEqual([]); expect(((await blogProps({})) as any).props.sanity).toEqual({ state: "unavailable" });
  });
  it("builds no articles ahead when the copy can't be saved, so a later failure can't stop the build", async () => {
    building(); writeFileSync(join(root, ".next"), "in the way"); expect(await paths()).toEqual([]);
  });
  it("an empty answer is real, but keeps the older copy", async () => {
    await goodBuild(); const before = readFileSync(copy, "utf8"); sources.sanity.mockResolvedValue([]);
    expect(await paths()).toEqual([]); expect(((await blogProps({})) as any).props.sanity).toEqual({ state: "fresh" }); expect(readFileSync(copy, "utf8")).toBe(before);
  });
  it("isn't written on the live site", async () => { live(); await blogProps({}); await articleProps({ params: { slug: "one" } }); expect(existsSync(copy)).toBe(false); });
});

it("says not found only when Sanity answers without the article, and checks again after 60 seconds", async () => {
  live(); expect(await articleProps({ params: { slug: "not-yet" } })).toEqual({ notFound: true, revalidate: 60 });
});
