// Server-only: reads the "alias.grouped" runtime switch (lib/featureSwitches) into the client-safe snapshot in ./flags.
// Row value: {"on": true, "payload": {"writes": true, "readerOrigin": "https://fhfhockey.com/"}}.
//   on          replaces PLAYER_ALIAS_GROUPED_REVIEW_ENABLED
//   writes      replaces PLAYER_ALIAS_GROUPED_REPLAY_POST_READY (true only when written exactly true)
//   readerOrigin replaces PLAYER_ALIAS_PROJECTED_READER_ORIGIN (an https origin with path "/")
// Anything malformed reads OFF. The pilot and history scopes stay env-gated and parked.
import { getSwitch, type SwitchState } from "lib/featureSwitches";
import { ALIAS_SWITCHES_OFF, refreshAliasSwitches, registerAliasSwitchLoader, type AliasSwitchSnapshot } from "./flags";

export const ALIAS_SWITCH_KEY = "alias.grouped" as const;

function validOrigin(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && url.pathname === "/" && !url.search && !url.hash;
  } catch {
    return false;
  }
}

export function aliasSnapshotFrom(state: SwitchState): AliasSwitchSnapshot {
  if (!state.on) return ALIAS_SWITCHES_OFF;
  const payload = state.payload ?? {};
  if (typeof payload !== "object" || Array.isArray(payload)) return ALIAS_SWITCHES_OFF;
  const { writes, readerOrigin } = payload as { writes?: unknown; readerOrigin?: unknown };
  if (writes !== undefined && typeof writes !== "boolean") return ALIAS_SWITCHES_OFF;
  if (readerOrigin !== undefined && !validOrigin(readerOrigin)) return ALIAS_SWITCHES_OFF;
  return Object.freeze({ grouped: true, writes: writes === true, readerOrigin: readerOrigin ?? null });
}

registerAliasSwitchLoader(async () => aliasSnapshotFrom(await getSwitch(ALIAS_SWITCH_KEY)));

/** Await at a server entry point; returns the snapshot the getters in ./flags now read. */
export const loadAliasSwitches = () => refreshAliasSwitches();
