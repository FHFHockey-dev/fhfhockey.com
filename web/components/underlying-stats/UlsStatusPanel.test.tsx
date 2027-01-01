import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import UlsStatusPanel from "./UlsStatusPanel";
import type { UlsRouteStatus } from "lib/underlying-stats/ulsRouteStatus";

const ready = { latestSnapshotDate: "2026-03-14", rowCount: 12, status: "ready" as const };
const pending = { latestSnapshotDate: null, rowCount: 0, status: "pending" as const };
const status = { teamRatings: ready, skaterOffenseRatings: ready, skaterDefenseRatings: pending,
  goalieRatings: ready, playerPredictions: pending, gamePredictions: pending, modelMarketFlags: pending } as UlsRouteStatus;

describe("B88 status copy", () => {
  afterEach(cleanup);
  it("explains skater snapshot dates without promising data or changing the cards", () => {
    render(<UlsStatusPanel status={status} variant="skater" />);
    expect(screen.getByText("The dates above identify the latest available ratings and model snapshots.")).toBeTruthy();
    expect(screen.getByText("Offensive ratings")).toBeTruthy();
    expect(screen.getByText("12")).toBeTruthy();
    expect(screen.getAllByText("Awaiting first snapshot")).toHaveLength(2);
    expect(screen.queryByText(/route family is wired/)).toBeNull();
  });
  it("explains goalie snapshot dates without changing cards", () => {
    render(<UlsStatusPanel status={status} variant="goalie" />);
    expect(screen.getByText("The dates above identify the latest available ratings and model snapshots.")).toBeTruthy();
    expect(screen.getByText("Goalie ratings")).toBeTruthy();
    expect(screen.getByText("12")).toBeTruthy();
  });
  it("preserves the team branch and null status behavior", () => {
    const { rerender, container } = render(<UlsStatusPanel status={status} variant="team" />);
    expect(screen.getByText(/route family is wired/)).toBeTruthy();
    rerender(<UlsStatusPanel status={null} variant="skater" />);
    expect(container.textContent).toBe("");
  });
});
