import React from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import GoalieWorkloadPanel from "./GoalieWorkloadPanel";

const { presentation } = vi.hoisted(() => ({ presentation: { workload: undefined as any } }));
vi.mock("./contexts/GameGridContext", () => ({ useGoaliePresentation: () => presentation, useTeams: () => ({ 6: { id: 6, name: "Boston Bruins", abbreviation: "BOS", logo: "" } }) }));
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

it.each([
  ["11:59 p.m.", "2026-11-19T04:59:00Z", "2026-11-18"], ["midnight", "2026-11-19T05:00:00Z", "2026-11-18"],
  ["2:59 a.m.", "2026-11-19T07:59:00Z", "2026-11-18"], ["3:00 a.m.", "2026-11-19T08:00:00Z", "2026-11-19"],
])("asks for past starts through the grid's today (%s)", async (_label, now, through) => {
  vi.setSystemTime(new Date(now));
  const reader = vi.fn((_request: { through: string }) => new Promise<never>(() => {}));
  presentation.workload = { snapshot: null, reader, seasonId: 20262027, selectedFrom: "2026-11-16", selectedThrough: "2026-12-13" };
  await act(async () => { render(<GoalieWorkloadPanel />); });
  expect(reader.mock.calls.map(([request]) => request.through)).toEqual([through]);
});
