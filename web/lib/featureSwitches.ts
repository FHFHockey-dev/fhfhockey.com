// lib/featureSwitches.ts
//
// Runtime feature switches stored in public.feature_switches
// (supabase/migrations/20261213120000_feature_switches.sql). Server-only: reads with the service-role client.
// Fails closed: any error, timeout, missing row or malformed value reads as OFF. See featureSwitches.ADOPT.md.

import type { SupabaseClient } from "@supabase/supabase-js";
import { getServiceRoleClient } from "lib/supabase/server";

type FeatureSwitchDefinition = {
  lane: string;
  description: string;
};

// Known keys. Each lane renames its placeholder when it adopts a switch; the row key in the table must match.
export const FEATURE_SWITCHES = {
  "alias.grouped": {
    lane: "Player Alias",
    description: "Grouped alias review (on), scheduled writes (payload.writes) and the projected reader origin (payload.readerOrigin).",
  },
  "wigo.placeholder": {
    lane: "WiGO pilot",
    description: "Placeholder for the WiGO pilot lane. No adopter yet.",
  },
  "p6.placeholder": {
    lane: "Sustainability P6",
    description: "Placeholder for the Sustainability P6 lane. No adopter yet.",
  },
} as const satisfies Record<string, FeatureSwitchDefinition>;

export type FeatureSwitchKey = keyof typeof FEATURE_SWITCHES;

export type SwitchState = {
  readonly on: boolean;
  readonly payload: unknown;
};

export const SWITCH_CACHE_TTL_MS = 30_000;
export const SWITCH_READ_TIMEOUT_MS = 2_000;

const OFF: SwitchState = Object.freeze({ on: false, payload: null });

const cache = new Map<string, { state: SwitchState; expiresAt: number }>();
const inFlight = new Map<string, Promise<SwitchState>>();
const logged = new Set<string>();

function offOnce(key: string, reason: string, detail?: unknown): SwitchState {
  const tag = `${key}:${reason}`;
  if (!logged.has(tag)) {
    logged.add(tag);
    console.warn(`[featureSwitches] ${key} reads OFF (${reason})`, detail ?? "");
  }
  return OFF;
}

function parseValue(key: string, value: unknown): SwitchState {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    typeof (value as { on?: unknown }).on !== "boolean"
  ) {
    return offOnce(key, "malformed value");
  }
  const { on, payload } = value as { on: boolean; payload?: unknown };
  return Object.freeze({ on, payload: payload ?? null });
}

async function readSwitch(key: string): Promise<SwitchState> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // feature_switches is not in the generated Database types yet.
    const client = getServiceRoleClient() as unknown as SupabaseClient;
    const query = client
      .from("feature_switches")
      .select("value")
      .eq("key", key)
      .abortSignal(controller.signal)
      .maybeSingle();
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error(`timed out after ${SWITCH_READ_TIMEOUT_MS} ms`));
      }, SWITCH_READ_TIMEOUT_MS);
    });
    const { data, error } = await Promise.race([Promise.resolve(query), timeout]);
    if (error) return offOnce(key, "read error", error.message ?? error);
    if (!data) return offOnce(key, "no row");
    return parseValue(key, (data as { value?: unknown }).value);
  } catch (error) {
    return offOnce(key, "read failed", error instanceof Error ? error.message : error);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Reads a runtime switch. Never throws; anything other than a well-formed row with `on: true` is OFF.
 * Every outcome (including OFF from a missing row or an error) is cached per instance for SWITCH_CACHE_TTL_MS,
 * and an expired entry is never served: a failed refresh reads OFF.
 */
export function getSwitch(key: FeatureSwitchKey): Promise<SwitchState> {
  const hit = cache.get(key);
  if (hit && hit.expiresAt > Date.now()) return Promise.resolve(hit.state);

  const pending = inFlight.get(key);
  if (pending) return pending;

  const read = readSwitch(key)
    .then((state) => {
      cache.set(key, { state, expiresAt: Date.now() + SWITCH_CACHE_TTL_MS });
      return state;
    })
    .finally(() => inFlight.delete(key));
  inFlight.set(key, read);
  return read;
}
