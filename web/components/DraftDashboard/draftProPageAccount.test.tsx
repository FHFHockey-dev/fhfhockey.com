import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

// Each panel can open after the stored session has changed, so it has to say whose page it is on.
const opened = vi.hoisted(() => ({ drafts: vi.fn(), scenarios: vi.fn(), reports: vi.fn() }));
vi.mock("contexts/AuthProviderContext", () => ({ useAuth: () => ({ user: { id: "page-account" } }) }));
vi.mock("hooks/useDraftProAccess", () => ({ useDraftProAccess: () => ({ access: null }) }));
vi.mock("hooks/useSavedDrafts", () => ({ useSavedDrafts: (...args: unknown[]) => { opened.drafts(...args); return { drafts: [], status: "idle", error: null, conflict: null, opened: null, cancelAutosave: () => undefined }; } }));
vi.mock("hooks/useDraftProScenarios", () => ({ useDraftProScenarios: (...args: unknown[]) => { opened.scenarios(...args); return { result: null, saved: [], status: "idle", error: null, listLoading: false, listError: null, stale: false }; } }));
vi.mock("hooks/useDraftProReports", () => ({ useDraftProReports: (...args: unknown[]) => { opened.reports(...args); return { saved: [], report: null, status: "idle", error: null, listLoading: false, listError: null }; } }));
import SavedDraftsWorkspace from "./SavedDraftsWorkspace";
import { ScenarioComparisonWorkspace } from "./ScenarioComparisonWorkspace";
import { AnalyticalReportsPanel } from "./AnalyticalReportsPanel";

afterEach(cleanup);
it("opens Saved Drafts, scenarios and reports for the page's account", () => {
  render(<SavedDraftsWorkspace getBrowserSnapshot={() => ({}) as any} applyBrowserSnapshot={() => false} players={[]} annotations={{ favorites: [], notes: [], tiers: {} } as any} onAnnotationsChange={() => undefined} />);
  render(<ScenarioComparisonWorkspace eligible={false} input={null} />);
  render(<AnalyticalReportsPanel eligible={false} input={null} />);
  expect([opened.drafts.mock.calls[0], opened.scenarios.mock.calls[0], opened.reports.mock.calls[0]]).toEqual([["page-account"], [null, false, "page-account"], [false, null, "page-account"]]);
});
