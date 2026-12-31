import { act } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";

import { Footer } from "components/Layout/Layout";

vi.mock("components/Layout/Header", () => ({ default: () => null }));
vi.mock("components/SocialMedias", () => ({ default: () => null }));
vi.mock("next/link", () => ({ default: "a" }));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function hydrateFooter(server: Date, browser: Date, changeBrand = false) {
  const container = document.createElement("div");
  const errors: unknown[] = [];
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

  vi.setSystemTime(server);
  container.innerHTML = renderToString(<Footer />);
  const footer = container.querySelector("footer")!;
  const [brand, copyright] = footer.querySelectorAll("small");
  expect(copyright.textContent).toBe(`© ${server.getFullYear()} FHFHockey`);
  if (changeBrand) brand.textContent = "Different brand";

  vi.setSystemTime(browser);
  let root!: ReturnType<typeof hydrateRoot>;
  await act(async () => {
    root = hydrateRoot(container, <Footer />, { onRecoverableError: (e) => errors.push(e) });
  });
  try {
    return {
      errors,
      warnings: [...error.mock.calls, ...warn.mock.calls],
      reused: container.firstElementChild === footer && footer.contains(copyright),
      text: copyright.textContent,
    };
  } finally {
    act(() => root.unmount());
  }
}

const december = new Date(2026, 11, 31, 19);
const january = new Date(2027, 0, 1);

it.each([
  ["UTC server ahead", january, december],
  ["static page behind", december, new Date(2027, 0, 2)],
  ["same year", january, january],
] as const)("hydrates the footer in place with the visitor's year: %s", async (_, server, browser) => {
  expect(await hydrateFooter(server, browser)).toEqual({
    errors: [],
    warnings: [],
    reused: true,
    text: `© ${browser.getFullYear()} FHFHockey`,
  });
});

it("still reports a mismatch in the neighboring brand", async () => {
  const { errors, reused } = await hydrateFooter(january, january, true);
  expect(errors.length).toBeGreaterThan(0);
  expect(reused).toBe(false);
});
