import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const route = vi.hoisted(() => ({ pathname: "/" }));
vi.mock("next/image", () => ({ default: () => null }));
vi.mock("next/router", () => ({ useRouter: () => ({ pathname: route.pathname, query: {} }) }));
vi.mock("lib/supabase/public-client", () => ({ default: { from: vi.fn() } }));
vi.mock("components/SocialMedias", () => ({ default: () => null }));

import MobileMenu from "components/Layout/MobileMenu/MobileMenu";
import NavbarItems from "components/Layout/NavbarItems/NavbarItems";
import items from "components/Layout/NavbarItems/NavbarItemsData";

beforeEach(() => {
  route.pathname = "/";
  HTMLDialogElement.prototype.showModal = vi.fn();
  HTMLDialogElement.prototype.close = vi.fn();
});
afterEach(cleanup);

const menus = [
  ["desktop", () => render(<NavbarItems items={items} onItemClick={vi.fn()} />)],
  ["mobile", () => render(<MobileMenu visible onItemClick={vi.fn()} />)],
] as const;

describe.each(menus)("Skater Form in the %s menu", (_, show) => {
  it("is listed once, under Analytics", () => {
    show();
    const links = document.querySelectorAll('a[href="/skater-form"]');
    expect(links).toHaveLength(1);
    const button = screen.getByRole("button", { name: /^Analytics/, hidden: true });
    const panel = document.getElementById(button.getAttribute("aria-controls")!)!;
    expect(within(panel).getByText("Skater Form").closest("a")).toBe(links[0]);
  });

  it("is marked as the current page on the entry page and on a skater", () => {
    route.pathname = "/skater-form/[[...player]]";
    show();
    expect([...document.querySelectorAll('[aria-current="page"]')].map((link) => link.getAttribute("href"))).toEqual(["/skater-form"]);
  });

  it("does not list the two closed Buy Low / Sell High pages", () => {
    show();
    expect([...document.querySelectorAll("a")].filter((link) => /buy-low|sell-high/.test(link.getAttribute("href") ?? ""))).toEqual([]);
  });
});
