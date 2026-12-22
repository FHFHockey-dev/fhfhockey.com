import React from "react";
import { mkdtempSync, readFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sanity = vi.hoisted(() => vi.fn());
vi.mock("lib/sanity/sanity.server", () => ({ getClient: () => ({ fetch: sanity }) }));
vi.mock("lib/sanity/sanity", () => ({ urlFor: () => ({ url: () => "/chart.png" }) }));
vi.mock("next/image", () => ({ default: ({ fill, priority, unoptimized, ...props }: any) => React.createElement("img", props) }));
vi.mock("next/head", () => ({ default: ({ children }: any) => <>{children}</> }));
import Blog, { getStaticProps } from "pages/blog";

const item = (slug: string, date = "Mon, 21 Dec 2026 12:00:00 GMT") => `<item><title>Post ${slug}</title><link>https://fhfhockey.substack.com/p/${slug}</link>${date && `<pubDate>${date}</pubDate>`}<description>About ${slug}</description><content:encoded><![CDATA[<p>Body</p>]]></content:encoded></item>`;
const feed = (...items: string[]) => `<?xml version="1.0"?><rss version="2.0"><channel><title>FHFH</title>${items.join("")}</channel></rss>`;
const answer = (body: string, status = 200) => vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { status })));
const fail = (error: Error) => vi.stubGlobal("fetch", vi.fn().mockRejectedValue(error));
const own = { slug: "own-post", title: "Our own post", publishedAt: "2026-12-01T12:00:00Z", summary: "Own", mainImage: null, author: null, topics: null };
const slugs = (result: any) => result.props.posts.map((post: any) => post.slug);
const FAILURES: Array<[string, () => void]> = [
  ["a timeout", () => fail(new DOMException("The operation was aborted due to timeout", "TimeoutError"))],
  ["a refused connection", () => fail(new TypeError("fetch failed", { cause: new Error("ECONNREFUSED") }))],
  ["a 500", () => answer("Internal Server Error", 500)],
  ["a web page instead of a feed", () => answer("<!doctype html><html><body>Checking your browser</body></html>")],
  ["a feed cut off between posts", () => answer(feed(item("new-one"), item("new-two")).split("<item><title>Post new-two")[0])],
  ["a feed cut off inside a post", () => answer(feed(item("new-one"), item("new-two")).slice(0, -90))],
  ["a feed whose posts are all unusable", () => answer(feed(item("undated", "")))],
];

let root: string, copy: string;
const building = () => vi.stubEnv("NEXT_PHASE", "phase-production-build");
const live = () => vi.stubEnv("NEXT_PHASE", "phase-production-server");
const goodBuild = async () => { building(); answer(feed(item("saved-one"), item("saved-two"))); await getStaticProps({}); };
beforeEach(() => {
  // jsdom has no AbortSignal.timeout; fetch is stubbed, so the signal itself is never used.
  vi.stubGlobal("AbortSignal", Object.assign(class {}, { timeout: () => undefined }));
  root = mkdtempSync(join(tmpdir(), "blog-feed-")); copy = join(root, ".next/cache/fhfh/substack-posts.json");
  vi.spyOn(process, "cwd").mockReturnValue(root); vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.useFakeTimers({ now: new Date("2026-12-22T15:00:00Z"), toFake: ["Date"] }); sanity.mockResolvedValue([own]);
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); rmSync(root, { recursive: true, force: true }); });

describe("blog build when the Substack feed works", () => {
  it("is fresh, shows no notice and saves a copy for the next build", async () => {
    building(); answer(feed(item("saved-one")));
    const result: any = await getStaticProps({});
    expect(slugs(result)).toEqual(["substack/saved-one", "own-post"]);
    expect(result.props.substack).toEqual({ state: "fresh" }); expect(result.revalidate).toBe(300);
    expect(JSON.parse(readFileSync(copy, "utf8"))).toMatchObject({ savedAt: "2026-12-22T15:00:00.000Z", posts: [{ slug: "saved-one" }] });
    render(<Blog {...result.props} />); expect(screen.queryByText(/Substack posts/)).toBeNull();
  });
  it("skips one post without a date and keeps the others", async () => {
    building(); answer(feed(item("dated"), item("undated", "")));
    const result: any = await getStaticProps({});
    expect(slugs(result)).toEqual(["substack/dated", "own-post"]); expect(result.props.substack).toEqual({ state: "fresh" });
  });
  it("treats a complete feed with no posts as a real answer, but keeps the older saved copy", async () => {
    await goodBuild(); answer(feed());
    const result: any = await getStaticProps({});
    expect(slugs(result)).toEqual(["own-post"]); expect(result.props.substack).toEqual({ state: "fresh" });
    expect(JSON.parse(readFileSync(copy, "utf8")).posts).toHaveLength(2);
  });
  it("still builds when the copy can't be written", async () => {
    building(); writeFileSync(join(root, ".next"), "in the way"); answer(feed(item("saved-one")));
    expect(slugs(await getStaticProps({}))).toEqual(["substack/saved-one", "own-post"]);
  });
});

describe.each(FAILURES)("blog build after %s", (_name, breakFeed) => {
  it("uses the saved posts and says how old they are", async () => {
    await goodBuild(); const before = readFileSync(copy, "utf8");
    vi.setSystemTime(new Date("2026-12-24T15:00:00Z")); breakFeed();
    const result: any = await getStaticProps({});
    expect(slugs(result)).toEqual(["substack/saved-one", "substack/saved-two", "own-post"]);
    expect(result.props.substack).toEqual({ state: "stale", asOf: "2026-12-22T15:00:00.000Z" }); expect(result.revalidate).toBe(60);
    expect(readFileSync(copy, "utf8")).toBe(before);
    render(<Blog {...result.props} />); expect(screen.getByText("Substack posts as of December 22, 2026.")).toBeTruthy();
  });
  it("builds with our own posts and says so when there is no saved copy", async () => {
    building(); breakFeed();
    const result: any = await getStaticProps({});
    expect(slugs(result)).toEqual(["own-post"]); expect(result.props.substack).toEqual({ state: "unavailable" }); expect(result.revalidate).toBe(60);
    expect(existsSync(copy)).toBe(false);
    render(<Blog {...result.props} />); expect(screen.getByText("Substack posts couldn't be loaded right now.")).toBeTruthy();
  });
  it("fails a live refresh, so the last good page stays, even with a saved copy", async () => {
    await goodBuild(); live(); breakFeed();
    await expect(getStaticProps({})).rejects.toThrow();
  });
});

describe("saved copy and recovery", () => {
  const damaged: Array<[string, string]> = [
    ["cut off", '{"savedAt":"2026-12-20T15:00:00.000Z","posts":[{"slug":"x"'], ["not a copy", "[]"], ["empty", '{"savedAt":"2026-12-20T15:00:00.000Z","posts":[]}'],
    ["dated in the future", '{"savedAt":"2027-12-20T15:00:00.000Z","posts":[{"slug":"x","title":"X","summary":"","publishedAt":"2026-12-01T00:00:00.000Z","author":"FHFH","imageUrl":"/x.png"}]}'],
    ["missing a title", '{"savedAt":"2026-12-20T15:00:00.000Z","posts":[{"slug":"x","summary":"","publishedAt":"2026-12-01T00:00:00.000Z","author":"FHFH","imageUrl":"/x.png"}]}'],
  ];
  it.each(damaged)("ignores a copy that is %s", async (_name, text) => {
    building(); mkdirSync(dirname(copy), { recursive: true }); writeFileSync(copy, text); fail(new Error("down"));
    const result: any = await getStaticProps({});
    expect(slugs(result)).toEqual(["own-post"]); expect(result.props.substack).toEqual({ state: "unavailable" });
  });
  it("dates the saved copy by New York time, so an evening build isn't shown as tomorrow", () => {
    render(<Blog posts={[]} substack={{ state: "stale", asOf: "2026-12-23T02:00:00.000Z" }} />);
    expect(screen.getByText("Substack posts as of December 22, 2026.")).toBeTruthy();
  });
  it("recovers on the next live refresh and drops the notice", async () => {
    building(); fail(new Error("down")); expect(((await getStaticProps({})) as any).props.substack.state).toBe("unavailable");
    live(); answer(feed(item("back")));
    const result: any = await getStaticProps({});
    expect(slugs(result)).toEqual(["substack/back", "own-post"]); expect(result.props.substack).toEqual({ state: "fresh" }); expect(result.revalidate).toBe(300);
  });
  it("never says nothing is published when the feed failed and we have no posts of our own", async () => {
    building(); sanity.mockResolvedValue([]); fail(new Error("down"));
    const result: any = await getStaticProps({}); render(<Blog {...result.props} />);
    expect(screen.queryByText("No articles published yet.")).toBeNull(); expect(screen.getByText("Substack posts couldn't be loaded right now.")).toBeTruthy();
  });
  it("still stops the build when Sanity fails", async () => {
    building(); answer(feed(item("saved-one"))); sanity.mockRejectedValue(new Error("Sanity down"));
    await expect(getStaticProps({})).rejects.toThrow("Sanity down");
  });
});
