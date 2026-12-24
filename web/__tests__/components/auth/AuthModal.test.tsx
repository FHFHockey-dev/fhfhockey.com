import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("lib/supabase/client", () => ({ default: { auth: {} } }));

import AuthModal from "components/auth/AuthModal";

function Page() {
  const [open, setOpen] = useState(false);
  const [, setRenders] = useState(0);
  return (
    <>
      <button onClick={() => setOpen(true)}>Open sign-in</button>
      <button onClick={() => setRenders((count) => count + 1)}>Behind the dialog</button>
      {/* A new onClose on every render, as the site header passes it. */}
      <AuthModal open={open} onClose={() => setOpen(false)} />
    </>
  );
}

function openDialog() {
  render(<Page />);
  const opener = screen.getByRole("button", { name: "Open sign-in" });
  opener.focus();
  fireEvent.click(opener);
  return { opener, dialog: screen.getByRole("dialog", { name: "Authentication" }) };
}

const closeX = () => screen.getByRole("button", { name: "Close authentication modal" });
const lastButton = () => screen.getByRole("button", { name: "Close" });
/** Returns true when the dialog moved the focus itself instead of leaving Tab to the browser. */
const pressTab = (shiftKey = false) =>
  !fireEvent.keyDown(document.activeElement ?? document.body, { key: "Tab", shiftKey });

afterEach(cleanup);

describe("AuthModal keyboard focus", () => {
  it("moves the focus into the dialog when it opens", () => {
    openDialog();
    expect(document.activeElement).toBe(closeX());
  });

  it("goes from the last control to the first with Tab", () => {
    openDialog();
    lastButton().focus();
    expect(pressTab()).toBe(true);
    expect(document.activeElement).toBe(closeX());
  });

  it("goes from the first control to the last with Shift+Tab", () => {
    openDialog();
    expect(pressTab(true)).toBe(true);
    expect(document.activeElement).toBe(lastButton());
  });

  it("leaves Tab to the browser between the first and last control", () => {
    openDialog();
    screen.getByLabelText("Email").focus();
    expect(pressTab()).toBe(false);
    expect(pressTab(true)).toBe(false);
  });

  it("brings the focus back in when it is outside the dialog", () => {
    openDialog();
    const behind = screen.getByRole("button", { name: "Behind the dialog" });
    behind.focus();
    expect(pressTab()).toBe(true);
    expect(document.activeElement).toBe(closeX());
    behind.focus();
    expect(pressTab(true)).toBe(true);
    expect(document.activeElement).toBe(lastButton());
  });

  it.each([
    ["Tab", false, () => screen.getByRole("button", { name: "Sign In" })],
    ["Shift+Tab", true, () => screen.getByLabelText("Email")],
  ])("goes on from the last field with %s when a request took the focus away", (_name, shiftKey, next) => {
    openDialog();
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "fixture@example.com" } });
    const password = screen.getByLabelText("Password");
    fireEvent.change(password, { target: { value: "made-up" } });
    password.focus();
    // A browser takes the focus off a field that is switched off; jsdom does not, so the test does it.
    password.blur();
    expect(document.activeElement).toBe(document.body);
    expect(pressTab(shiftKey)).toBe(true);
    expect(document.activeElement).toBe(next());
  });

  it("keeps the focus where it is when the page behind re-renders", () => {
    openDialog();
    const email = screen.getByLabelText("Email");
    email.focus();
    fireEvent.click(screen.getByRole("button", { name: "Behind the dialog" }));
    expect(document.activeElement).toBe(email);
  });

  it.each([
    ["Escape", () => fireEvent.keyDown(document.activeElement!, { key: "Escape" })],
    ["the × button", () => fireEvent.click(closeX())],
    ["the Close button", () => fireEvent.click(lastButton())],
    ["a click beside the dialog", () => fireEvent.click(screen.getByRole("dialog").parentElement!)],
  ])("closes with %s and gives the focus back to the opener", (_name, close) => {
    const { opener } = openDialog();
    screen.getByLabelText("Email").focus();
    close();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });
});
