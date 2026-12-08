import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import SetupSteps, { type SetupStep } from "./SetupSteps";

afterEach(cleanup);

const steps = (onSelect = vi.fn()): SetupStep[] => [
  { id: "league", label: "League", done: true, status: "Synced with Yahoo.", action: { label: "Change setup", onSelect } },
  { id: "roster", label: "Roster", done: false, status: "Add your players to start.", action: { label: "Review roster", onSelect } },
  { id: "plan", label: "Plan", done: false, status: "Add your roster to get a plan.", action: { label: "Open Account settings", href: "/account" } },
];

describe("SetupSteps", () => {
  it("marks the first step not done as the current one", () => {
    render(<SetupSteps steps={steps()} />);
    expect(screen.getByRole("button", { name: "League, done" }).getAttribute("aria-current")).toBeNull();
    expect(screen.getByRole("button", { name: "Roster, to do" }).getAttribute("aria-current")).toBe("step");
    expect(screen.getByRole("button", { name: "Plan, to do" }).getAttribute("aria-current")).toBeNull();
  });

  it("opens one step's panel, runs its action and closes", () => {
    const onSelect = vi.fn();
    render(<SetupSteps steps={steps(onSelect)} />);
    const roster = screen.getByRole("button", { name: "Roster, to do" });
    fireEvent.click(roster);
    expect(roster.getAttribute("aria-expanded")).toBe("true");
    const panel = screen.getByRole("group", { name: "Step 2 of 3: Roster" });
    expect(roster.getAttribute("aria-controls")).toBe(panel.id);
    expect(panel.textContent).toContain("Add your players to start.");
    fireEvent.click(screen.getByRole("button", { name: "Review roster" }));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("group")).toBeNull();
  });

  it("closes on Escape and returns focus to the step", () => {
    render(<SetupSteps steps={steps()} />);
    const roster = screen.getByRole("button", { name: "Roster, to do" });
    fireEvent.click(roster);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("group")).toBeNull();
    expect(document.activeElement).toBe(roster);
  });

  it("renders a link action as a link", () => {
    render(<SetupSteps steps={steps()} />);
    fireEvent.click(screen.getByRole("button", { name: "Plan, to do" }));
    expect(screen.getByRole("link", { name: "Open Account settings" }).getAttribute("href")).toBe("/account");
  });
});
