import { useEffect, useState } from "react";

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** A league's saved import instant is independent of account sync or mapping timestamps. */
export function formatFantraxSettingsAge(importedAt: string | null | undefined, nowMs: number): string {
  const unknown = "Settings saved: time unknown";
  // A timestamp without an explicit zone is ambiguous; an invalid or future time cannot establish age.
  if (typeof importedAt !== "string" || !Number.isFinite(nowMs) ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(importedAt)) return unknown;
  const day = importedAt.slice(0, 10);
  const calendar = new Date(`${day}T00:00:00Z`);
  if (!Number.isFinite(calendar.getTime()) || calendar.toISOString().slice(0, 10) !== day) return unknown;
  const savedMs = Date.parse(importedAt);
  if (!Number.isFinite(savedMs) || savedMs > nowMs) return unknown;

  const ageMs = nowMs - savedMs;
  const days = Math.floor(ageMs / DAY_MS);
  const hours = Math.floor(ageMs / (60 * MINUTE_MS));
  const age = days ? `${days} day${days === 1 ? "" : "s"} old`
    : hours ? `${hours} hour${hours === 1 ? "" : "s"} old` : "less than an hour old";
  const savedTime = new Intl.DateTimeFormat("en-US", {
    month: "short", day: "numeric", hour: "numeric", minute: "2-digit", hour12: true,
  }).format(savedMs);
  return `Settings saved ${savedTime} · ${age}${ageMs >= DAY_MS ? " · Out of date" : ""}`;
}

export default function FantraxSettingsAge({ importedAt }: { importedAt: string | null | undefined }) {
  const [nowMs, setNowMs] = useState<number | null>(null);
  useEffect(() => {
    // Refresh immediately on a new saved timestamp and continue updating while the panel is open.
    setNowMs(Date.now());
    const timer = window.setInterval(() => setNowMs(Date.now()), MINUTE_MS);
    return () => window.clearInterval(timer);
  }, [importedAt]);
  return nowMs == null ? null : <span>{formatFantraxSettingsAge(importedAt, nowMs)}</span>;
}
