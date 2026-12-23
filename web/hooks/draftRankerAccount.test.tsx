import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** The browser's one stored session. Made-up people. */
const browser = vi.hoisted(() => ({ stored: null as null | { access_token: string; user: { id: string } } }));
vi.mock("lib/supabase/client", () => ({ default: { auth: { getSession: async () => ({ data: { session: browser.stored }, error: null }) } } }));

import { useCommunityDraftRankings } from "hooks/useCommunityDraftRankings";
import { useDraftContributionPreference } from "hooks/useDraftContributionPreference";
import { useDraftPlayerSearch } from "hooks/useDraftPlayerSearch";
import { useDraftRanking } from "hooks/useDraftRanking";

const signIn = (id: string | null) => { browser.stored = id ? { access_token: `token-${id}`, user: { id } } : null; };
/** Stand-in API. */
const server = vi.fn(async (url: string, init?: RequestInit) => {
  const who = (init!.headers as Record<string, string>).Authorization.replace("Bearer token-", "");
  const ok = (data: unknown) => ({ ok: true, status: 200, json: async () => ({ data }) });
  if (url.endsWith("/draft-ranker")) return ok({ initialized: true, ranking: { id: `board-${who}` } });
  const board = /rankingId=([\w-]+)/.exec(url)?.[1] ?? (init?.body ? JSON.parse(String(init.body)).rankingId : undefined);
  if (board && board !== `board-${who}`) return { ok: false, status: 404, json: async () => ({ error: { code: "not_found", message: "No such board." } }) };
  if (url.includes("/entries")) return ok({ ranking: { id: board, lockVersion: 1 }, entries: [] });
  return ok({ contributionEnabled: who === "bob" });
});
const sent = (path: string, method?: string) => server.mock.calls.filter(([url, init]) => url.endsWith(path) && (init?.method ?? "GET") === (method ?? "GET")).map(([, init]) => (init!.headers as Record<string, string>).Authorization);
const wrapper = () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } }); 
  return function Wrapper({ children }: { children: ReactNode }) { return <QueryClientProvider client={client}>{children}</QueryClientProvider>; };
};
const refused = /signed in to a different account now/;

describe("Draft Ranker account checks", () => {
  beforeEach(() => { server.mockClear(); vi.stubGlobal("fetch", server); signIn("ann"); });

  it("sends the account's own token while it is signed in", async () => {
    const { result } = renderHook(() => useDraftContributionPreference("ann"), { wrapper: wrapper() });
    await waitFor(() => expect(result.current.state.data).toEqual({ contributionEnabled: false }));
    await act(async () => { await result.current.mutation.mutateAsync(true); });
    expect(sent("/pairwise/consent", "POST")).toEqual(["Bearer token-ann"]);
  });
  it.each([["someone else is signed in", "bob", refused], ["nobody is signed in", null, /session expired/]])("sends no account-wide change once %s", async (_label, who, message) => {
    const ann = wrapper();
    const consent = renderHook(() => useDraftContributionPreference("ann"), { wrapper: ann });
    const ranking = renderHook(() => useDraftRanking("ann"), { wrapper: ann });
    const search = renderHook(() => useDraftPlayerSearch("ann", "", false, true), { wrapper: ann });
    await waitFor(() => expect(consent.result.current.state.data && ranking.result.current.entries.data).toBeTruthy());
    signIn(who); server.mockClear();
    await act(async () => {
      await expect(consent.result.current.mutation.mutateAsync(true)).rejects.toThrow(message);
      await expect(ranking.result.current.initialize.mutateAsync()).rejects.toThrow(message);
      await expect(search.result.current.requestAddition.mutateAsync({ rawName: "Made Up" } as any)).rejects.toThrow(message);
    });
    expect(server).not.toHaveBeenCalled();
  });
  it("keeps showing the account the page was loaded for", async () => {
    const ann = wrapper();
    const consent = renderHook(() => useDraftContributionPreference("ann"), { wrapper: ann });
    const ranking = renderHook(() => useDraftRanking("ann"), { wrapper: ann });
    await waitFor(() => expect(consent.result.current.state.data && ranking.result.current.entries.data).toBeTruthy());
    signIn("bob");
    await act(async () => { await consent.result.current.state.refetch(); await ranking.result.current.bootstrap.refetch(); await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(consent.result.current.state.data).toEqual({ contributionEnabled: false });
    expect(ranking.result.current.bootstrap.data?.ranking?.id).toBe("board-ann");
    await act(async () => { await expect(ranking.result.current.reorder.mutateAsync({ playerId: 1, action: "up" } as any)).rejects.toThrow("No such board."); });
  });
  it("shows community rankings with the page's own ranks, or none", async () => {
    signIn("bob");
    const ann = renderHook(() => useCommunityDraftRankings("ann", 1), { wrapper: wrapper() });
    await waitFor(() => expect(ann.result.current.error?.message).toMatch(refused)); expect(server).not.toHaveBeenCalled();
    const visitor = vi.fn(async (_url: string, _init?: RequestInit) => ({ ok: true, json: async () => ({ data: { rows: [] } }) })); vi.stubGlobal("fetch", visitor);
    const nobody = renderHook(() => useCommunityDraftRankings(null, 1), { wrapper: wrapper() });
    await waitFor(() => expect(nobody.result.current.data).toEqual({ rows: [] })); expect(visitor.mock.calls[0][1]?.headers).not.toHaveProperty("Authorization");
  });
});
