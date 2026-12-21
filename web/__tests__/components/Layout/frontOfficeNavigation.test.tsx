import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/image", () => ({ default: () => null }));
vi.mock("next/router", () => ({ useRouter: () => ({ pathname: "/", query: {} }) }));
vi.mock("lib/supabase/public-client", () => ({ default: { from: vi.fn() } }));
vi.mock("components/SocialMedias", () => ({ default: () => null }));
vi.mock("components/RosterAutopsy/RosterAutopsy", () => ({ default: () => null }));

beforeEach(() => {
  vi.resetModules();
  HTMLDialogElement.prototype.showModal = vi.fn();
  HTMLDialogElement.prototype.close = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

function deployment(mode: "production" | "development") {
  const target = mode === "production" ? "production" : undefined;
  vi.stubEnv("NODE_ENV", mode);
  for (const name of ["VERCEL_ENV", "VERCEL_TARGET_ENV", "NEXT_PUBLIC_VERCEL_ENV", "NEXT_PUBLIC_VERCEL_TARGET_ENV"]) {
    vi.stubEnv(name, target);
  }
}

const hrefs = () => [...document.querySelectorAll("a")].map((link) => link.getAttribute("href"));
const account = { displayName: "Test Manager", email: "manager@example.test" };

describe.each([["production", 0], ["development", 1]] as const)("Front Office links in %s", (mode, count) => {
  it("applies to the desktop menu, which has no account input", async () => {
    deployment(mode);
    const { default: NavbarItems } = await import("components/Layout/NavbarItems/NavbarItems");
    const { default: items } = await import("components/Layout/NavbarItems/NavbarItemsData");
    render(<NavbarItems items={items} onItemClick={vi.fn()} />);
    expect(hrefs().filter((href) => href === "/roster-autopsy")).toHaveLength(count);
    expect(hrefs()).toContain("/roster-schedule-optimizer");
  });

  it.each([["signed out", false], ["signed in", true]] as const)("applies to the mobile menu when %s", async (_, signedIn) => {
    deployment(mode);
    const { default: MobileMenu } = await import("components/Layout/MobileMenu/MobileMenu");
    render(<MobileMenu visible entryPoint="tools" onItemClick={vi.fn()}
      showAuthButton={!signedIn} showAccountControls={signedIn} accountUser={signedIn ? account : null} />);
    expect(screen.queryAllByText(account.displayName).length > 0).toBe(signedIn);
    expect(hrefs().filter((href) => href === "/roster-autopsy")).toHaveLength(count);
    expect(hrefs()).toContain("/roster-schedule-optimizer");
  });

  it("decides the direct route from the deployment, ignoring the request", async () => {
    deployment(mode);
    const { getServerSideProps } = await import("pages/roster-autopsy");
    const get = getServerSideProps as (context?: unknown) => unknown;
    const expected = count ? { props: {} } : { notFound: true };
    expect(get()).toEqual(expected);
    expect(get({
      query: { tradeDesk: "manual", preview: "1" },
      req: { headers: { cookie: "sb-access-token=signed-in", host: "localhost:3000", "x-vercel-env": "preview" } },
    })).toEqual(expected);
  });
});
