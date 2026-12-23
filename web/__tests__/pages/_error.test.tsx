import React from "react";
import { existsSync } from "node:fs";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("next/head", () => ({ default: ({ children }: any) => <>{children}</> }));
import ErrorPage from "pages/_error";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("says the page is temporarily unavailable, links home, and loads nothing itself", () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  render(<ErrorPage />);
  expect(screen.getByRole("heading", { level: 1, name: "This page is temporarily unavailable" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Go to home" }).getAttribute("href")).toBe("/");
  expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  expect(screen.queryByText(/not found|application error|internal server/i)).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

it("is rendered on request, because Next replaces a static error page with the failed page in the browser", async () => {
  expect((ErrorPage as any).getInitialProps).toBeTypeOf("function");
  expect(existsSync("pages/500.tsx")).toBe(false);
});

it.each([[500, "500 · Play stopped"], [503, "503 · Play stopped"], [undefined, "Play stopped"]])("treats status %s as our fault", async (status, label) => {
  const props = await (ErrorPage as any).getInitialProps(status ? { res: { statusCode: status } } : { err: new Error("crash in the browser") });
  render(<ErrorPage {...props} />);
  expect(screen.getByText(label as string)).toBeTruthy();
  expect(screen.getByRole("heading", { level: 1, name: "This page is temporarily unavailable" })).toBeTruthy();
});

it("tells a visitor with a bad address to check it, without blaming the site or offering a pointless retry", async () => {
  render(<ErrorPage {...await (ErrorPage as any).getInitialProps({ res: { statusCode: 400 } })} />);
  expect(screen.getByText("400 · Offside")).toBeTruthy();
  expect(screen.getByRole("heading", { level: 1, name: "This address doesn't work" })).toBeTruthy();
  expect(screen.queryByText(/our side|temporarily/i)).toBeNull();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(screen.getByRole("link", { name: "Go to home" }).getAttribute("href")).toBe("/");
});
