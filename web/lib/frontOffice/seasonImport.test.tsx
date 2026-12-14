import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import SeasonEvidenceImport from "components/FrontOffice/SeasonEvidenceImport";
import { emptyWorkspace } from "lib/rosterAutopsy/manual";
import { applySeasonReport, previewSeasonReport, REPORT_BYTE_LIMIT } from "./seasonImport";
import { emptyOfficeData } from "./workspace";
import type { OfficeContext, OfficePlayer } from "./types";

const player = (id: string, name: string, team: string, eligibility = "C"): OfficePlayer => ({ id, name, team, eligibility, status: "active" });
const basis = { source: "Manual report 42", season: "2025–26", from: "2025-10-07", through: "2025-12-01" };
function fixture(): OfficeContext {
  return { ...emptyOfficeData(), slots: emptyWorkspace().slots, slotsReviewed: true, principalId: null,
    own: { id: "own", name: "Team", reviewed: true, asOf: "", players: [player("a", "Ace, Junior", "ANA"), player("b", "Bea", "BOS", "G")] } };
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
describe("local season totals report", () => {
  it("imports named columns, quoted names, explicit zeros and missing cells across classes", () => {
    const ctx = fixture();
    const csv = 'Player,Team,GP,G,A,P,S,SV,SA,GA,TOI,SV%\r\n"Ace, Junior",ANA,10,3,0,3,8,,,,,\r\nBea,BOS,10,,,,,100,110,10,600:30,.909';
    const report = previewSeasonReport(ctx,csv,basis);
    expect(report.matches.map(m => m.sample.stats)).toEqual([{ G: 3, A: 0, PTS: 3, SOG: 8 }, { SV: 100, SA: 110, GA: 10, MIN: 600.5 }]);
    expect(report.ignoredColumns).toEqual(["SV%"]);
    expect(report.matches[0].sample.source).toBe("Manual report 42 · 2025-2026 NHL regular season");
    const recent = { ...report.matches[0].sample, games: 2 };
    const next = applySeasonReport({ a: { recent } }, report);
    expect(next.a.recent).toEqual(recent);
    expect(next.a.season?.from).toBe(basis.from);
    const byId = previewSeasonReport(ctx, "Office ID\tGP\tG\tPPP\na\t4\t0\t", basis);
    expect(byId.matches[0].sample.stats).toEqual({ G: 0, PPP: null });
  });
  it("rejects ambiguous, split-team, mismatched and incomplete source rows", () => {
    const ctx = fixture();
    ctx.wire = [player("bb","Bea","CHI","G")];
    const report = previewSeasonReport(ctx,'Player,Team,GP,SV,Season\nBea,,2,50,20252026\n"Ace, Junior",ANA,5,,20242025',basis);
    expect(report.matches).toHaveLength(0);
    expect(report.skipped[0]).toMatch(/Ambiguous/); expect(report.skipped[1]).toMatch(/different or unknown season/);
    const split = previewSeasonReport(ctx,"Player,Team,GP,SV\nBea,BOS,2,50\nBea,NSH,3,90", basis);
    expect(split.matches).toEqual([]);
    const scope = previewSeasonReport(ctx,"Player,Team,GP,SV,GameType\nBea,BOS,2,50,playoffs", basis);
    expect(scope.skipped[0]).toMatch(/regular-season/);
    expect(previewSeasonReport(ctx,"Player,Team,GP,SV\nBea,BOS,2,",basis).matches).toEqual([]);
    expect(() => previewSeasonReport(ctx,"x".repeat(REPORT_BYTE_LIMIT + 1),basis)).toThrow(/1 MB/);
    expect(() => previewSeasonReport(ctx,"Player,GP,G\nBea,2,1",{ ...basis,source: "" })).toThrow(/source/);
  });
  it("performs no requests and applies only after identity and source review", async () => {
    const ctx = fixture(), onEvidence = vi.fn(), fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    render(<SeasonEvidenceImport context={ctx} onEvidence={onEvidence} />);
    const input = screen.getByLabelText("Season report file") as HTMLInputElement;
    const file = new File(["Player,Team,GP,SV\nBea,BOS,2,50"], "season.csv", { type: "text/csv" });
    Object.defineProperty(file, "text", { value: async () => "Player,Team,GP,SV\nBea,BOS,2,50" });
    fireEvent.change(input, { target: { files: [file] } });
    for (const [label, text] of [["Report source and edition",basis.source],["Report NHL season",basis.season],["Report coverage start",basis.from],["Report coverage through",basis.through]]) {
      fireEvent.change(screen.getByLabelText(label), { target: { value: text } });
    }
    fireEvent.submit(input.closest("form")!);
    await waitFor(() => expect(screen.getByText("1 matched player")).toBeTruthy());
    expect(fetch).not.toHaveBeenCalled(); expect(onEvidence).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText(/I reviewed the matched identities/));
    fireEvent.click(screen.getByText("Import matched season totals"));
    expect(onEvidence.mock.calls[0][0].b.season.stats).toEqual({ SV: 50 });
    expect(fetch).not.toHaveBeenCalled();
  });
  it("hides internal Office ID diagnostics in production mode", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.resetModules();
    const { default: ProdImport } = await import("components/FrontOffice/SeasonEvidenceImport");
    const ctx = fixture();
    render(<ProdImport context={ctx} onEvidence={vi.fn()} />);
    const input = screen.getByLabelText("Season report file") as HTMLInputElement;
    const file = new File(["Player,Team,GP,SV\nBea,BOS,2,50"], "season.csv", { type: "text/csv" });
    Object.defineProperty(file, "text", { value: async () => "Player,Team,GP,SV\nBea,BOS,2,50" });
    fireEvent.change(input, { target: { files: [file] } });
    for (const [label, text] of [["Report source and edition",basis.source],["Report NHL season",basis.season],["Report coverage start",basis.from],["Report coverage through",basis.through]]) {
      fireEvent.change(screen.getByLabelText(label), { target: { value: text } });
    }
    fireEvent.submit(input.closest("form")!);
    await waitFor(() => expect(screen.getByText("1 matched player")).toBeTruthy());
    const preview = screen.getByRole("region", { name: "Season report preview" });
    expect(within(preview).queryByText(/Office ID/)).toBeNull();
  });
});
