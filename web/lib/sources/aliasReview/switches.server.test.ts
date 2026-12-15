import { afterEach, describe, expect, it, vi } from "vitest";

import * as flags from "./flags";
import { aliasSnapshotFrom, ALIAS_SWITCH_KEY, loadAliasSwitches } from "./switches.server";
import { register } from "../../../instrumentation";

const { getSwitch } = vi.hoisted(() => ({ getSwitch: vi.fn() }));
vi.mock("lib/featureSwitches", () => ({ getSwitch }));

afterEach(() => getSwitch.mockReset());

describe("alias.grouped runtime switch", () => {
  it("maps the row onto the three retired env switches", () => {
    expect(aliasSnapshotFrom({ on: false, payload: { writes: true } })).toEqual({ grouped: false, writes: false, readerOrigin: null });
    expect(aliasSnapshotFrom({ on: true, payload: null })).toEqual({ grouped: true, writes: false, readerOrigin: null });
    expect(aliasSnapshotFrom({ on: true, payload: { writes: true, readerOrigin: "https://fhfhockey.com/" } }))
      .toEqual({ grouped: true, writes: true, readerOrigin: "https://fhfhockey.com/" });
  });

  it.each([
    ["writes not a boolean", { writes: "true" }],
    ["http origin", { writes: true, readerOrigin: "http://fhfhockey.com/" }],
    ["origin with a path", { writes: true, readerOrigin: "https://fhfhockey.com/lines" }],
    ["array payload", [true]],
    ["string payload", "on"],
  ])("reads a malformed payload (%s) as OFF", (_label, payload) => {
    expect(aliasSnapshotFrom({ on: true, payload })).toEqual(flags.ALIAS_SWITCHES_OFF);
  });

  it("registers the loader on import, reads the one key, and fails closed", async () => {
    getSwitch.mockResolvedValueOnce({ on: true, payload: { writes: true } });
    expect(await loadAliasSwitches()).toMatchObject({ grouped: true, writes: true });
    expect(getSwitch).toHaveBeenCalledWith(ALIAS_SWITCH_KEY);
    expect(flags.groupedAliasReviewEnabled()).toBe(true);
    expect(flags.groupedAliasWritesReady()).toBe(true);
    getSwitch.mockRejectedValueOnce(new Error("database unavailable"));
    expect(await loadAliasSwitches()).toEqual(flags.ALIAS_SWITCHES_OFF);
    expect(flags.groupedAliasReviewEnabled()).toBe(false);
    expect(flags.groupedAliasWritesReady()).toBe(false);
  });
});

describe("instrumentation", () => {
  it("registers the alias loader in the Node runtime only", async () => {
    vi.stubEnv("NEXT_RUNTIME", "edge");
    await expect(register()).resolves.toBeUndefined();
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    await expect(register()).resolves.toBeUndefined();
    vi.unstubAllEnvs();
  });
});
