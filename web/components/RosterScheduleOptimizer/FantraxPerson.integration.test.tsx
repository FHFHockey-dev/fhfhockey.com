import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
// The Fantrax loader is switched on at build time, so the switch is set before the page module loads.
const state = vi.hoisted(() => { process.env.NEXT_PUBLIC_FANTRAX_RSO_ROSTER_READ = "true"; return { user: { id: "owner" } as { id: string } | null, isLoading: false, session: "owner" as string | null }; });
vi.mock("contexts/AuthProviderContext", () => ({ useAuth: () => state }));
vi.mock("lib/supabase/client", () => { const empty: unknown = new Proxy({}, { get: (_, key) => key === "then" ? (done: (value: unknown) => void) => done({ data: null, error: null }) : () => empty });
  return { default: { from: () => empty, auth: { getSession: async () => ({ data: { session: state.session ? { access_token: `token-${state.session}`, user: { id: state.session } } : null } }) } } }; });
vi.mock("components/RosterScheduleOptimizer/canonicalSchedule", async original => ({ ...await original<typeof import("./canonicalSchedule")>(),
  useCanonicalSchedule: () => ({ games: [], teams: [], complete: false, error: "Offline calendar fixture" }) }));
import RosterScheduleOptimizer from "./RosterScheduleOptimizer";

const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 80)); });
const teams = { success: true, league: { access: "chosen_by_user", league: { externalLeagueKey: "leagueA01", name: "League A" }, teams: [{ teamKey: "ta", name: "Team Alpha" }, { teamKey: "tb", name: "Team Beta" }] } };
async function load(during = () => {}) {
  const sent: Array<string | undefined> = [];
  vi.stubGlobal("Worker", undefined); vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/provider")) { sent.push((init?.headers as Record<string, string>).Authorization); during(); return { ok: true, status: 200, json: async () => teams } as Response; }
    return { ok: true, status: 200, json: async () => ({ data: null }) } as Response;
  }));
  render(<RosterScheduleOptimizer />); await settle();
  const group = screen.getByRole("group", { name: "Load from Fantrax", hidden: true });
  const press = (name: string) => fireEvent.click([...group.querySelectorAll("button")].find(button => button.textContent === name)!);
  press("League ID"); fireEvent.change(group.querySelector("input")!, { target: { value: "leagueA01" } }); press("Find teams"); await settle();
  return { sent, text: () => group.textContent! };
}
afterEach(() => { cleanup(); localStorage.clear(); sessionStorage.clear(); state.session = "owner"; vi.unstubAllGlobals(); });

it("loads Fantrax teams for the page's person", async () => { const { sent, text } = await load(); expect(sent).toEqual(["Bearer token-owner"]); expect(text()).toContain("Team Alpha"); });
it("asks Fantrax nothing with another person's session", async () => {
  state.session = "someone-else"; const { sent, text } = await load(); expect(sent).toEqual([]); expect(text()).toContain("You're signed in to a different account now, so nothing was loaded"); });
it("shows no Fantrax answer once the session changed hands", async () => {
  const { sent, text } = await load(() => { state.session = "someone-else"; }); expect(sent).toHaveLength(1); expect(text()).not.toContain("Team Alpha"); expect(text()).toContain("so nothing was loaded"); });
