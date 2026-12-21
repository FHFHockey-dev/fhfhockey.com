import { afterEach, expect, it, vi } from "vitest";

vi.mock("components/RosterAutopsy/RosterAutopsy", () => ({ default: () => null }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

it.each([
  // Node mode, client build, server deployment, explicit target, listed, accessible
  ["production", "production", "production", "production", false, false],
  ["production", undefined, undefined, undefined, false, false],
  ["production", "preview", "preview", "staging", false, false],
  ["production", "preview", "production", undefined, true, false],
  ["production", "production", "preview", undefined, false, false],
  ["production", "preview", "preview", "preview", true, true],
  ["production", "preview", "preview", undefined, true, true],
  ["development", undefined, undefined, undefined, true, true],
] as const)("Front Office in %s, build %s, server %s, target %s", async (mode, build, server, target, listed, open) => {
  vi.stubEnv("NODE_ENV", mode);
  vi.stubEnv("NEXT_PUBLIC_VERCEL_ENV", build);
  vi.stubEnv("NEXT_PUBLIC_VERCEL_TARGET_ENV", target);
  vi.stubEnv("VERCEL_ENV", server);
  vi.stubEnv("VERCEL_TARGET_ENV", target);

  const { default: desktop, MOBILE_NAVIGATION_GROUPS: mobile } = await import("components/Layout/NavbarItems/NavbarItemsData");
  for (const menu of [desktop, mobile]) {
    const links = menu.flatMap(item => item.type === "link" ? [item] : item.groups.flatMap(group => group.items));
    expect(links.filter(link => link.href === "/roster-autopsy")).toHaveLength(listed ? 1 : 0);
    expect(links.filter(link => link.href === "/roster-schedule-optimizer")).toHaveLength(1);
  }
  const { getServerSideProps } = await import("pages/roster-autopsy");
  expect(getServerSideProps()).toEqual(open ? { props: {} } : { notFound: true });
});
