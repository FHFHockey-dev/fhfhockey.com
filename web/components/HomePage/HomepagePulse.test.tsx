import { act, cleanup, render, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import HomepagePulse from "./HomepagePulse";

describe("HomepagePulse", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ points: [] })));
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("renders only an unlabeled decorative line", () => {
    const { container } = render(
      <HomepagePulse
        initialPoints={[
          { timestamp: "2026-06-16T12:00:00.000Z", value: 0.08 },
          { timestamp: "2026-06-17T12:00:00.000Z", value: 0.12 },
        ]}
      />,
    );

    const svg = container.querySelector("svg");
    expect(svg).toBeTruthy();
    expect(svg?.getAttribute("aria-hidden")).toBe("true");
    const paths = svg?.querySelectorAll("path");
    expect(paths).toHaveLength(3);
    expect(paths?.[0].getAttribute("d")).toBe(paths?.[1].getAttribute("d"));
    expect(paths?.[1].getAttribute("d")).toBe(paths?.[2].getAttribute("d"));
    expect(svg?.querySelector("text, title, foreignObject")).toBeNull();
    expect(container.textContent).toBe("");
  });

  it("states whose accuracy it draws without adding visible text", () => {
    const { container } = render(<HomepagePulse accuracyPoints={[
      { timestamp: "2026-12-14", value: 0.6, playerCount: 200, population: "skaters_only" },
      { timestamp: "2026-12-16", value: 0.7, playerCount: 210, population: "skaters_only" },
    ]} />);
    expect(container.querySelector("svg")!.getAttribute("data-accuracy-population")).toBe("skaters_only");
    expect(container.textContent).toBe("");
  });

  it("draws forward through closely spaced dates following a long gap", () => {
    const { container } = render(<HomepagePulse accuracyPoints={[
      { timestamp: "2026-11-01", value: 0.60 },
      { timestamp: "2026-11-21", value: 0.72 },
      { timestamp: "2026-11-22", value: 0.55 },
      { timestamp: "2026-11-23", value: 0.64 },
    ]} />);
    const path = container.querySelector("path")!.getAttribute("d")!;
    const coordinates = path.match(/-?\d+(?:\.\d+)?/g)!.map(Number);
    const x = coordinates.filter((_, index) => index % 2 === 0);
    expect(x[0]).toBe(0);
    expect(x.at(-1)).toBe(100);
    expect(x).toEqual([...x].sort((a, b) => a - b));
  });

  it("plots one finite reading per timestamp in chronological order", () => {
    const first = { timestamp: "2026-11-01", value: 0.6 };
    const last = { timestamp: "2026-11-05", value: 0.75 };
    const { container, rerender } = render(<HomepagePulse accuracyPoints={[first, last]} />);
    const expected = container.querySelector("path")!.getAttribute("d");
    rerender(<HomepagePulse accuracyPoints={[
      { ...last, value: 0.2 }, { timestamp: "invalid", value: 1 },
      last, first, { timestamp: "2026-11-06", value: NaN },
    ]} />);
    expect(container.querySelector("path")!.getAttribute("d")).toBe(expected);
    rerender(<HomepagePulse accuracyPoints={[first, first]} />);
    expect(container.querySelector("path")).toBeNull();
  });

  it("cycles through accuracy, model edge, and daily visitors without adding labels", () => {
    vi.useFakeTimers();
    const { container } = render(
      <HomepagePulse
        accuracyPoints={[
          { timestamp: "2026-08-03", value: 0.75 },
          { timestamp: "2026-08-04", value: 0.8 },
        ]}
        initialPoints={[
          { timestamp: "2026-08-03T00:00:00.000Z", value: 0.08 },
          { timestamp: "2026-08-04T00:00:00.000Z", value: 0.16 },
          { timestamp: "2026-08-05T00:00:00.000Z", value: 0.11 },
        ]}
        initialVisitorPoints={[
          { timestamp: "2026-08-03T00:00:00.000Z", value: 30 },
          { timestamp: "2026-08-04T00:00:00.000Z", value: 18 },
          { timestamp: "2026-08-05T00:00:00.000Z", value: 42 },
        ]}
      />,
    );
    const firstPath = container.querySelector("path")?.getAttribute("d");
    const series = container.querySelector("g");

    act(() => vi.advanceTimersByTime(8_000));
    expect(series?.className.baseVal).toContain("homepagePulseSeriesFading");

    act(() => vi.advanceTimersByTime(600));
    const secondPath = container.querySelector("path")?.getAttribute("d");
    act(() => vi.advanceTimersByTime(8_000));
    const thirdPath = container.querySelector("path")?.getAttribute("d");
    expect(new Set([firstPath, secondPath, thirdPath]).size).toBe(3);
    act(() => vi.advanceTimersByTime(8_000));
    expect(container.querySelector("path")?.getAttribute("d")).toBe(firstPath);
    expect(series?.className.baseVal).not.toContain(
      "homepagePulseSeriesFading",
    );
    expect(container.querySelector("text, title, foreignObject")).toBeNull();
    expect(container.textContent).toBe("");
  });

  it("rotates accuracy and visitors when there are no model odds", () => {
    vi.useFakeTimers();
    const { container } = render(
      <HomepagePulse
        accuracyPoints={[
          { timestamp: "2026-11-09", value: 0.65, playerCount: 90 },
          { timestamp: "2026-11-10", value: 0.71, playerCount: 40 },
        ]}
        initialVisitorPoints={[
          { timestamp: "2026-11-09T00:00:00.000Z", value: 30 },
          { timestamp: "2026-11-10T00:00:00.000Z", value: 18 },
          { timestamp: "2026-11-11T00:00:00.000Z", value: 42 },
        ]}
      />,
    );

    const accuracy = container.querySelector("path")?.getAttribute("d");
    expect(accuracy).toBeTruthy();
    act(() => vi.advanceTimersByTime(8_600));
    const visitors = container.querySelector("path")?.getAttribute("d");
    expect(visitors).toBeTruthy();
    expect(visitors).not.toBe(accuracy);
    act(() => vi.advanceTimersByTime(8_000));
    expect(container.querySelector("path")?.getAttribute("d")).toBe(accuracy);
    expect(container.textContent).toBe("");
  });

  it("alternates accuracy and the number of players graded when visitor and odds feeds are empty", () => {
    vi.useFakeTimers();
    const { container } = render(<HomepagePulse accuracyPoints={[
      { timestamp: "2026-11-09", value: 0.65, playerCount: 220 },
      { timestamp: "2026-11-10", value: 0.71, playerCount: 45 },
      { timestamp: "2026-11-11", value: 0.75, playerCount: 160 },
    ]} />);
    const path = () => container.querySelector("path")!.getAttribute("d");
    const accuracy = path();
    act(() => vi.advanceTimersByTime(8_600));
    expect(path()).not.toBe(accuracy);
    act(() => vi.advanceTimersByTime(8_000));
    expect(path()).toBe(accuracy);
    expect(container.textContent).toBe("");
  });

  it("stays blank until visitor data arrives when both other series are empty", async () => {
    vi.mocked(fetch).mockImplementation(async () => Response.json({ points: [
      { timestamp: "2026-11-09", value: 30 },
      { timestamp: "2026-11-10", value: 18 },
    ] }));
    const { container } = render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <HomepagePulse />
      </SWRConfig>,
    );
    expect(container.querySelector("svg")).toBeNull();
    expect(container.textContent).toBe("");
    await waitFor(() => expect(container.querySelector("path")).toBeTruthy());
    expect(container.textContent).toBe("");
  });
});
