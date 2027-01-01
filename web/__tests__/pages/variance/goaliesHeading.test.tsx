import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import GoalieVariancePage from "pages/variance/goalies";

vi.mock("lib/cors-fetch", () => ({default: vi.fn(() => new Promise(() => {}))}));
vi.mock("lib/supabase", () => ({default: {from: vi.fn(() => {throw new Error("unexpected data read");})}}));
vi.mock("next/head", () => ({default: ({children}:{children:React.ReactNode}) => <>{children}</>}));
afterEach(cleanup);
describe("CW12869/12870/12893 Variance goalie ownership", () => {
  it("names the existing Variance route and links to the hub without changing the page destination", () => {
    render(<GoalieVariancePage/>);
    expect(document.querySelector("title")?.textContent).toBe("Variance Goalies | FHFHockey");
    expect(document.querySelector('meta[name="description"]')?.getAttribute("content")).toContain("Goalie variance");
    expect(screen.getByRole("heading", {name:"Variance Goalies", level:1})).toBeTruthy();
    expect(screen.getByRole("link", {name:"Back to Variance"}).getAttribute("href")).toBe("/variance");
  });
});
