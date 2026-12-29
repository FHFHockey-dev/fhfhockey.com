import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import NextStepLine from "./NextStepLine";
import { nextStep, type StepKind, type Waiting } from "./nextStep";
import type { ReactNode } from "react";

afterEach(cleanup);
const step = (kind: StepKind, content: ReactNode, id: string = kind): Waiting => ({ id, kind, content });
const show = (steps: Waiting[], notes: Array<{ id: string; content: ReactNode }> = [], stand?: ReactNode) => render(<NextStepLine {...nextStep(steps, notes)} stand={stand} />);
// TJ's own sentences, as the page writes them today. The line shows what it is given and never words them itself.
const FULL = "Your Oct 5–11 plan couldn't be saved on this device, so RSO stayed on that week and cleared nothing. Unsaved edits are only in this tab, so keep it open. Free up browser storage, then press Current week to try again.";
const REFUSED = "Your Oct 5–11 plan couldn't be saved on this device, so RSO stayed on that week and cleared nothing. Your edits are only in this tab. Allow this site to save data in your browser settings, then try saving again. If a reload is required, record your edits first. Reloading will discard unsaved changes.";
const OVER = "This week is over. Every game has been played, so its plan can't be changed; the days show the lineups as they were.";

describe("the line on top of the page", () => {
  it("says the one next step with its control in it, and the rest only on request", () => {
    show([step("question", <label>Adds left<input /></label>, "adds"), step("question", "How does your goalie minimum count?", "goalie")], [{ id: "schedule", content: "The game schedule may be out of date." }], <p>Where things stand</p>);
    const line = screen.getByRole("status"); expect(line).toHaveTextContent(/^Next:/); expect(within(line).getByLabelText("Adds left")).toBeVisible(); expect(screen.queryByText("How does your goalie minimum count?")).toBeNull(); expect(screen.queryByText("Where things stand")).toBeNull();
    const more = screen.getByRole("button", { name: "2 more" }); expect(more).toHaveAttribute("aria-expanded", "false"); fireEvent.click(more);
    expect(more).toHaveAttribute("aria-expanded", "true"); const list = document.getElementById(more.getAttribute("aria-controls")!)!; expect(within(list).getAllByRole("heading").map(node => node.textContent)).toEqual(["Also to do", "Good to know"]); expect(list).toHaveTextContent("Where things stand");
    fireEvent.click(more); expect(screen.queryByText("How does your goalie minimum count?")).toBeNull();
  });
  it.each([["full", FULL], ["refused", REFUSED]])("shows the %s storage warning whole, as an alert, without a click, word for word", (_, text) => {
    show([step("storage", text), step("week_over", OVER), step("question", "?")]); expect(screen.getByRole("alert").textContent).toBe(text); expect(screen.getByRole("status")).toHaveTextContent(OVER);
  });
  it("shows the ended week word for word, without a word of its own before it", () => { show([step("week_over", OVER)]); expect(screen.getByRole("status").textContent).toBe(OVER); });
  it("the sentences above are the ones in the code today", () => {
    const code = ["components/RosterScheduleOptimizer/RosterScheduleOptimizer.tsx", "lib/rosterScheduleOptimizer/deviceStorage.ts"].map(file => readFileSync(file, "utf8")).join("\n");
    for (const part of [" plan couldn't be saved on this device, so RSO stayed on that week and cleared nothing. ", "Unsaved edits are only in this tab, so keep it open. ", "press Current week to try again", REFUSED.slice(REFUSED.indexOf("Your edits")), "This week is over. Every game has been played, so ", "its plan can't be changed", "; the days show the lineups as they were."]) expect(code, part).toContain(part);
  });
  it("shows two versions of a plan beside an ended week, both at once", () => { show([step("week_over", OVER), step("two_plans", <button>Load the other</button>)]); expect(screen.getByRole("button", { name: "Load the other" })).toBeVisible(); expect(screen.getByRole("status")).toHaveTextContent(OVER); });
  it("takes no room and offers no count when nothing waits", () => { const { container } = show([]); expect(container).toBeEmptyDOMElement(); });
  it("keeps a field while other steps come and go, so a value being typed isn't lost", () => {
    const steps = [step("question", <label>Adds left<input /></label>, "adds")]; const { rerender } = show(steps); const field = screen.getByLabelText("Adds left"); fireEvent.change(field, { target: { value: "2" } });
    rerender(<NextStepLine {...nextStep([...steps, step("question", "x", "other")], [{ id: "n", content: "y" }])} />); expect(screen.getByLabelText("Adds left")).toBe(field); expect(field).toHaveValue("2");
  });
});
