export type RoleObservation = {
  skater: number;
  team: number;
  win: "season" | "last5" | "last10" | "last20";
  games: string[];
  played: number;
  known: number;
  votes: number;
  seconds: number;
  slot: string | null;
};

type RoleWorker = {
  rpc(name: "store_skater_role_observation", args: { p_date: string }): PromiseLike<{data: unknown; error: unknown}>;
};

/** Separate, unscheduled post-publication work. The database reads the skater sources itself. */
export async function runRoleWorker(date: string, client: RoleWorker, enabled = false) {
  if (!enabled) return null;
  if (!/^\d{4}-\d\d-\d\d$/.test(date) || date < "2026-07-01" || date >= "2027-07-01" ||
      !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date) {
    throw new Error("Expected a 2026–27 rank date");
  }
  const { data, error } = await client.rpc("store_skater_role_observation", {p_date: date});
  if (error || typeof data !== "number" || !Number.isSafeInteger(data) || data < 1) {
    throw new Error("Missing completed skater role batch");
  }
  return data;
}
