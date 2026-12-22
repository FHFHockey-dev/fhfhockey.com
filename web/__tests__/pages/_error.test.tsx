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
  expect(await (ErrorPage as any).getInitialProps?.({})).toEqual({});
  expect(existsSync("pages/500.tsx")).toBe(false);
});
