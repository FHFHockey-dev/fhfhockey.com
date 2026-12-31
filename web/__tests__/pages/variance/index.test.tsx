import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import VarianceLandingPage from "pages/variance";

afterEach(cleanup);

describe("CW12873 skater-facing Variance entry smoke", () => {
  it("renders the actual hub and exposes the skater route without navigating or fetching", () => {
    render(<VarianceLandingPage />);
    expect(screen.getByRole("heading", { name: "Goalie and Skater Variance Hub" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Skaters" }).getAttribute("href")).toBe("/variance/skaters");
  });
});
