import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import SettingsPanel, { type SettingRow } from "./SettingsPanel";

// jsdom has no modal dialogs; the real ones (list and date pickers, touch, keyboard) are tested in a browser.
beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
  // Without this a press has no place in jsdom.
  vi.stubGlobal("PointerEvent", MouseEvent);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const saved = vi.fn(), beneath = vi.fn();
function Page({ notice }: { notice?: string }) {
  const [open, setOpen] = useState(false), [shown, setShown] = useState<string | null>(null), button = useRef<HTMLButtonElement>(null);
  const rows: SettingRow[] = [
    { id: "adds", group: "week", name: "Adds left this week", words: "pickups moves waiver", value: "3 left", body: <label>Adds left<input defaultValue="3" onBlur={event => saved(event.target.value)} /></label> },
    { id: "goalie", group: "week", name: "Goalie starts so far", words: "minimum credited", value: "?", ask: true, body: <label>Starts<input /></label> },
    { id: "points", group: "league", name: "Points per stat", words: "scoring goals assists", value: "Goals 6", body: <label>Goals<input defaultValue="6" /></label> },
  ];
  return <><button ref={button} onClick={() => setOpen(true)}>Settings</button><button onClick={beneath}>Choose this move</button>
    <SettingsPanel open={open} onClose={() => setOpen(false)} opener={button} rows={rows} groups={[["week", "This week"], ["league", "League rules, set once"]]} shown={shown} onShow={setShown} notice={notice && <p>{notice}</p>} /></>;
}
const start = (props: { notice?: string } = {}) => { render(<Page {...props} />); const button = screen.getByRole("button", { name: "Settings" }); button.focus(); fireEvent.click(button); return { button, panel: screen.getByRole("dialog", { name: "Settings" }) }; };
/** The panel's own box; everything else of the window counts as beside it. */
const box = (panel: HTMLElement) => { panel.getBoundingClientRect = () => ({ left: 900, right: 1380, top: 0, bottom: 900, width: 480, height: 900, x: 900, y: 0, toJSON: () => ({}) }); };
const press = (panel: HTMLElement, from: [number, number], to = from, target: HTMLElement = panel) => { fireEvent.pointerDown(target, { clientX: from[0], clientY: from[1] }); fireEvent.click(panel, { clientX: to[0], clientY: to[1], detail: 1 }); };
const row = (panel: HTMLElement, name: RegExp) => within(panel).getByRole("button", { name });
beforeEach(() => { saved.mockClear(); beneath.mockClear(); });

describe("closing", () => {
  it.each(["beside", "Close", "Escape"])("%s closes it, keeps a value just typed and gives the focus back", way => {
    const { button, panel } = start(); box(panel); fireEvent.click(row(panel, /^Adds left/));
    const field = within(panel).getByLabelText("Adds left"); field.focus(); fireEvent.change(field, { target: { value: "2" } }); expect(saved).not.toHaveBeenCalled();
    if (way === "beside") press(panel, [200, 300]); else if (way === "Close") fireEvent.click(within(panel).getByRole("button", { name: "Close settings" })); else fireEvent(panel, new Event("cancel", { cancelable: true }));
    expect(saved).toHaveBeenCalledTimes(1); expect(saved).toHaveBeenCalledWith("2"); expect(screen.queryByRole("dialog")).toBeNull(); expect(document.activeElement).toBe(button); expect(beneath).not.toHaveBeenCalled();
  });
  it("stays open for a press inside, also one that is let go outside, and for one that began outside", () => {
    const { panel } = start(); box(panel);
    press(panel, [1000, 300]); press(panel, [1000, 300], [200, 300], within(panel).getByRole("searchbox")); expect(screen.getByRole("dialog")).toBe(panel);
    fireEvent.pointerDown(panel, { clientX: 200, clientY: 300 }); fireEvent.click(panel, { clientX: 1000, clientY: 300, detail: 1 }); expect(screen.getByRole("dialog")).toBe(panel);
  });
  it("stays open for the click a list makes when something is chosen in it, and for a click made by the keyboard", () => {
    const { panel } = start(); box(panel); fireEvent.click(panel, { clientX: 0, clientY: 0, detail: 0 }); fireEvent.click(panel, { clientX: 200, clientY: 300, detail: 1 }); expect(screen.getByRole("dialog")).toBe(panel);
  });
  it("gives the focus back without moving the page: the week stands where it was", () => {
    const { button, panel } = start(), focus = vi.spyOn(button, "focus"); fireEvent.click(within(panel).getByRole("button", { name: "Close settings" })); expect(focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true });
  });
  it("when the browser closes it by itself the page knows, and the button opens it again", () => {
    const { button, panel } = start() as { button: HTMLElement; panel: HTMLDialogElement }; panel.close(); fireEvent(panel, new Event("close")); expect(document.activeElement).toBe(button);
    fireEvent.click(button); expect(screen.getByRole("dialog")).toBe(panel);
    // The browser reports a close a moment later. By then it may be open again, and that report is about the time before.
    fireEvent(panel, new Event("close")); expect(screen.getByRole("dialog")).toBe(panel);
    fireEvent.click(within(panel).getByRole("button", { name: "Close settings" })); expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("one press beside doesn't count twice", () => {
    const { button, panel } = start(); box(panel); fireEvent.pointerDown(panel, { clientX: 200, clientY: 300 }); act(() => button.click()); fireEvent.click(panel, { clientX: 1000, clientY: 300, detail: 1 }); expect(screen.getByRole("dialog")).toBe(panel);
  });
});

describe("the week beside it can still be scrolled", () => {
  /** A list of 400 px in a box of 100 px, inside another such box; it goes on under the panel. jsdom lays nothing out. */
  const setup = (page = 0) => {
    const { panel } = start(); box(panel); const area = { left: 100, right: 1300, top: 0, bottom: 600, width: 1200, height: 600, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
    const make = (parent: Element, overflowY: string) => { const node = parent.appendChild(document.createElement("div")); node.style.overflowY = overflowY; node.getBoundingClientRect = () => area; Object.defineProperties(node, { scrollHeight: { value: 400 }, clientHeight: { value: 100 } }); return node; };
    const outer = make(document.body, "auto"), inner = make(outer, "auto"), cut = make(inner, "hidden"); Object.defineProperty(document, "scrollingElement", { configurable: true, value: { scrollTop: 0, scrollHeight: 600 + page, clientHeight: 600 } });
    return { panel, outer, inner, cut, wheel: (deltaY: number, clientX = 300, more = {}) => fireEvent.wheel(panel, { clientX, clientY: 300, deltaY, ...more }), done: () => { outer.remove(); Reflect.deleteProperty(document, "scrollingElement"); } };
  };
  it("scrolls the innermost list under the pointer, and the next one once that is at its end", () => {
    const { inner, outer, cut, wheel, done } = setup(); wheel(120); expect([inner.scrollTop, outer.scrollTop, cut.scrollTop]).toEqual([120, 0, 0]); wheel(2, 300, { deltaMode: 1 }); expect(inner.scrollTop).toBe(152);
    inner.scrollTop = 300; wheel(50); expect([inner.scrollTop, outer.scrollTop]).toEqual([300, 50]); wheel(-40); expect([inner.scrollTop, outer.scrollTop]).toEqual([260, 50]); done();
  });
  it("leaves the wheel alone over the panel, beside the list, and while the page itself can scroll", () => {
    const { inner, outer, wheel, done } = setup(); wheel(120, 1000); wheel(120, 50); expect([inner.scrollTop, outer.scrollTop]).toEqual([0, 0]); done(); cleanup();
    const long = setup(500); long.wheel(120); expect(long.inner.scrollTop).toBe(0); long.wheel(-10); expect(long.inner.scrollTop).toBe(0); long.done();
  });
});

describe("finding a setting", () => {
  it("shows every setting with its value under its group, and one opened at a time", () => {
    const { panel } = start(); expect(within(panel).getAllByRole("heading", { level: 3 }).map(node => node.textContent)).toEqual(["This week", "League rules, set once"]);
    expect(row(panel, /^Adds left this week/)).toHaveTextContent("3 left"); expect(row(panel, /^Goalie starts so far/)).toHaveTextContent("Needs an answer");
    fireEvent.click(row(panel, /^Adds left/)); expect(within(panel).getByLabelText("Adds left")).toBeVisible(); expect(row(panel, /^Adds left/)).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(row(panel, /^Points/)); expect(within(panel).getByLabelText("Adds left")).not.toBeVisible(); expect(within(panel).getByLabelText("Goals")).toBeVisible();
    fireEvent.click(row(panel, /^Points/)); expect(within(panel).getByLabelText("Goals")).not.toBeVisible();
  });
  it("finds by the words a manager uses, opens a single hit and says when there is none", () => {
    const { panel } = start(), search = within(panel).getByRole("searchbox", { name: "Find a setting" });
    fireEvent.change(search, { target: { value: " Assists " } }); expect(within(panel).getByLabelText("Goals")).toBeVisible(); expect(within(panel).queryByRole("button", { name: /^Adds left/ })).toBeNull(); expect(within(panel).getAllByRole("heading", { level: 3 })).toHaveLength(1);
    fireEvent.change(search, { target: { value: "zzz" } }); expect(within(panel).getByRole("status")).toHaveTextContent("No setting found for “zzz”.");
    fireEvent.change(search, { target: { value: "" } }); expect(row(panel, /^Adds left/)).toBeVisible();
  });
  it("starts with an empty search the next time, and keeps what was typed in a folded field", () => {
    const { button, panel } = start(); fireEvent.click(row(panel, /^Points/)); fireEvent.change(within(panel).getByLabelText("Goals"), { target: { value: "5" } }); fireEvent.change(within(panel).getByRole("searchbox"), { target: { value: "goalie" } });
    fireEvent.click(within(panel).getByRole("button", { name: "Close settings" })); fireEvent.click(button);
    expect(within(panel).getByRole("searchbox")).toHaveValue(""); expect(within(panel).getByLabelText("Goals", { selector: "input" })).toHaveValue("5");
  });
  it("shows a warning that comes up while it is open on top, before everything else", () => {
    const { panel } = start({ notice: "Your plan couldn't be saved." }), text = within(panel).getByText("Your plan couldn't be saved.");
    expect(text.compareDocumentPosition(within(panel).getByRole("searchbox")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
