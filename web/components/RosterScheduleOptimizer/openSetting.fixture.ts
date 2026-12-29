// For tests: opens the settings panel and unfolds one row, the way in that the Planner Setup tabs were before (TJ, December 28, 2026).
import { fireEvent, screen, within } from "@testing-library/react";

// jsdom has no modal dialogs.
HTMLDialogElement.prototype.showModal ??= function () { this.setAttribute("open", ""); };
HTMLDialogElement.prototype.close ??= function () { this.removeAttribute("open"); };
const panel = () => screen.queryByRole("dialog", { name: "Settings" });
export function openSetting(row: string): HTMLElement {
  if (!panel()) fireEvent.click(screen.getByRole("button", { name: /^Settings/ }));
  const button = within(panel()!).getByRole("button", { name: new RegExp(`^${row}`) });
  if (button.getAttribute("aria-expanded") === "false") fireEvent.click(button);
  return document.getElementById(button.getAttribute("aria-controls")!)!;
}
export const closeSettings = () => { if (panel()) fireEvent.click(within(panel()!).getByRole("button", { name: "Close settings" })); };
