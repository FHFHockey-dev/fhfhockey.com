import { parseActiveSustainabilityConfig } from "./config";
import { toPosGroup, type PosGroup } from "./priors";
import {
  scoreFrozenPlayerWindow,
  summarizeSkillLeagueReference,
  type ScoreGameInput,
} from "./score";
import { SUSTAINABILITY_SCORE_WINDOW_CODES } from "./runtimeContract";

type Window = typeof SUSTAINABILITY_SCORE_WINDOW_CODES[number];
type PlayerInput = {
  player_id: number;
  position_group: PosGroup;
  games: ScoreGameInput[];
  luck: Array<{ window_code: Window; stat_code: string; eb_z: unknown }>;
};
type Cycle = {
  season_id: number;
  generation: string;
  release_sha: string;
  config: Parameters<typeof parseActiveSustainabilityConfig>[0];
  league_inputs: Array<Parameters<typeof summarizeSkillLeagueReference>[0][number] & { position_code: string }>;
  player_count: number;
  inputs_complete: boolean;
};
type Page = { inputs: PlayerInput[]; input_digest: string };
type StoredScore = NonNullable<ReturnType<typeof scoreFrozenPlayerWindow>["row"]>;
type Outcome = {
  player_id: number;
  window_code: Window;
} & (
  | { status: "written"; score: Pick<StoredScore, "s_raw" | "s_100" | "components"> }
  | { status: "excluded" | "failed"; reason: string }
);

type Result = { data: unknown; error: unknown };
type SelectOne = {
  eq: (column: string, value: string | number) => SelectOne;
  single: () => PromiseLike<Result>;
};
type CycleClient = {
  from: (table: string) => { select: (columns: string) => SelectOne };
  rpc: (name: string, args: Record<string, unknown>) => PromiseLike<Result>;
};

async function value<T>(result: PromiseLike<Result>): Promise<T> {
  const { data, error } = await result;
  if (error) throw error;
  return data as T;
}

export function buildNaturalScorePageOutcomes(snapshot: string, cycle: Cycle, inputs: PlayerInput[]): Outcome[] {
  const config = parseActiveSustainabilityConfig(cycle.config);
  const references = {
    F: summarizeSkillLeagueReference(cycle.league_inputs.filter(row => toPosGroup(row.position_code) === "F")),
    D: summarizeSkillLeagueReference(cycle.league_inputs.filter(row => toPosGroup(row.position_code) === "D")),
  };
  const outcomes = inputs.flatMap((input) => SUSTAINABILITY_SCORE_WINDOW_CODES.map((window): Outcome => {
    const key = { player_id: input.player_id, window_code: window };
    try {
      const result = scoreFrozenPlayerWindow({
        ...key,
        window,
        snapshot_date: snapshot,
        season_id: cycle.season_id,
        pg: input.position_group,
        leagueSkill: references[input.position_group],
        weights: config.weights,
        provenance: config,
        games: input.games.slice(0, Number(window.slice(1))),
        luck: input.luck.filter(row => row.window_code === window),
      });
      if (result.row) {
        const { s_raw, s_100, components } = result.row;
        return { ...key, status: "written", score: { s_raw, s_100, components } };
      }
      if (result.exclusion) return { ...key, status: "excluded", reason: result.exclusion };
      return { ...key, status: "failed", reason: "score_guardrail_failed" };
    } catch {
      return { ...key, status: "failed", reason: "score_computation_failed" };
    }
  }));
  return outcomes.some(row => row.status === "failed")
    ? outcomes.map(row => row.status === "written"
      ? { player_id: row.player_id, window_code: row.window_code, status: "failed", reason: "page_aborted" }
      : row)
    : outcomes;
}

export async function runNaturalScoreCyclePage(args: {
  client: unknown;
  snapshot: string;
  season: number;
  offset: number;
  release: string;
  onWriteAttempt: () => void;
  onPageRecorded: (written: number) => void;
}) {
  const { snapshot, season, offset, release } = args;
  const client = args.client as CycleClient;
  const scope = { p_date: snapshot };
  if (offset === 0) {
    await value(client.rpc("capture_sustainability_score_cycle", { ...scope, p_season: season, p_release: release }));
  }
  const cycle = await value<Cycle>(client.from("sustainability_score_cycles")
    .select("season_id,generation,release_sha,config,league_inputs,player_count,inputs_complete").eq("snapshot_date", snapshot).single());
  if (cycle.season_id !== season || cycle.release_sha !== release) {
    throw new Error("Natural score cycle season or release changed between pages");
  }
  if (!cycle.inputs_complete) throw new Error("Natural score cycle input coverage is incomplete");
  const page = await value<Page>(client.from("sustainability_score_cycle_pages")
    .select("inputs,input_digest").eq("snapshot_date", snapshot).eq("page_offset", offset).single());
  const expectedPlayers = Math.max(0, Math.min(250, cycle.player_count - offset));
  if (!Array.isArray(page.inputs) || page.inputs.length !== expectedPlayers || !/^[0-9a-f]{64}$/.test(page.input_digest)) {
    throw new Error("Natural score cycle page readback is incomplete");
  }
  const outcomes = buildNaturalScorePageOutcomes(snapshot, cycle, page.inputs);
  const generation = { ...scope, p_generation: cycle.generation };
  args.onWriteAttempt();
  const receipt = await value<{ written: number; excluded: number; failed: number; ready: boolean; reused: boolean }>(
    client.rpc("record_sustainability_score_cycle_page", {
      ...generation, p_offset: offset, p_digest: page.input_digest, p_outcomes: outcomes,
    }),
  );
  const written = receipt.reused ? 0 : receipt.written;
  args.onPageRecorded(written);
  const finalization = receipt.ready
    ? await value<{ status: string }>(client.rpc("finalize_sustainability_score_cycle", generation)) : null;
  return {
    success: receipt.failed === 0 && (!receipt.ready || finalization?.status === "finalized"),
    season,
    snapshot_date: snapshot,
    qualification_generation: cycle.generation,
    qualification_input_digest: page.input_digest,
    qualification_release: cycle.release_sha,
    qualification_offset: offset,
    qualification_roster_players: cycle.player_count,
    qualification_page_reused: receipt.reused,
    processed_players: expectedPlayers,
    rows_upserted: written,
    qualified_written_keys: receipt.written,
    config_revision: cycle.config.model_version,
    model_version: cycle.config.score_model_version,
    config_hash: cycle.config.config_hash,
    rows_skipped_insufficient_inputs: receipt.excluded,
    failed_rows: receipt.failed,
    finalization,
  };
}
