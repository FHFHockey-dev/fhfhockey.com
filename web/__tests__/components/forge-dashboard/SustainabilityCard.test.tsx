import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { fetchCachedJsonMock } = vi.hoisted(() => ({ fetchCachedJsonMock: vi.fn() }));

vi.mock("lib/dashboard/clientFetchCache", () => ({
  fetchCachedJson: fetchCachedJsonMock
}));

import SustainabilityCard from "components/forge-dashboard/SustainabilityCard";

const renderCard = (dates: { hot: string; cold: string }) => {
  fetchCachedJsonMock.mockImplementation(async (url: string) => ({
    success: true,
    snapshot_date: url.includes("direction=hot") ? dates.hot : dates.cold,
    rows: []
  }));
  render(
    <SustainabilityCard date="2026-03-14" position="all" ownershipMin={0} ownershipMax={100} />
  );
};

afterEach(cleanup);

describe("SustainabilityCard dates", () => {
  it("shows both dates when the two lists are from different days", async () => {
    renderCard({ hot: "2026-03-14", cold: "2026-03-13" });
    expect(await screen.findByText("Last 10 • Trust 2026-03-13 • Fade 2026-03-14")).toBeTruthy();
  });

  it("shows one date when they match", async () => {
    renderCard({ hot: "2026-03-13", cold: "2026-03-13" });
    expect(await screen.findByText("Last 10 • 2026-03-13")).toBeTruthy();
  });
});
