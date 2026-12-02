// web/lib/sustainability/score.ts

import supabase from "lib/supabase/server";
import { fetchAllSupabasePages } from "lib/supabase/pagination";
import { FORWARD_POSITION_CODES, PosGroup } from "lib/sustainability/priors";
import { WindowCode } from "lib/sustainability/windows";
import { upsertRowsInChunks } from "./persist";
import {
  SUSTAINABILITY_SCORE_CONFIG_HASH,
  SUSTAINABILITY_SCORE_MODEL_VERSION,
  SUSTAINABILITY_SCORE_PROVENANCE_VERSION
} from "./runtimeContract";
import {
  applySustainabilityScoreGuardrails,
  clampSustainabilityZScore
} from "./guardrails";
import { buildSustainabilityExtremeMetadata } from "./observability";

// Skill stabilizer codes
export type SkillCode = "ixg60" | "icf60" | "hdcf60";
type SkillLeagueRow = {
  nst_ixg_per_60: unknown;
  nst_icf_per_60: unknown;
  nst_hdcf_per_60: unknown;
};
export type ScoreGameInput = {
  date: string | null;
  nst_ixg: unknown;
  nst_icf: unknown;
  nst_hdcf: unknown;
  nst_toi: unknown;
};
type ScoreLuckInput = { stat_code: string; eb_z: unknown };

// League references (mu, sigma) for each stabilizer stat per season x position group
export async function fetchSkillLeagueRef(
  season_id: number,
  pg: PosGroup,
  options: { client?: any; pageSize?: number } = {}
) {
  const client = options.client ?? (supabase as any);
  const data = await fetchAllSupabasePages<any>(
    ({ from, to }) =>
      client
        .from("player_totals_unified")
        .select(
          "player_id, position_code, nst_ixg_per_60, nst_icf_per_60, nst_hdcf_per_60, season_id"
        )
        .eq("season_id", season_id)
        .in("position_code", pg === "F" ? [...FORWARD_POSITION_CODES] : ["D"])
        .order("player_id", { ascending: true })
        .range(from, to),
    { pageSize: options.pageSize }
  );
  return summarizeSkillLeagueReference(data ?? []);
}

export function summarizeSkillLeagueReference(data: readonly SkillLeagueRow[]) {
  const vals = {
    ixg60: [] as number[],
    icf60: [] as number[],
    hdcf60: [] as number[]
  };
  // A player without an NST rate is left out of the reference, not counted as zero.
  const push = (arr: number[], value: unknown) => {
    if (value != null && Number.isFinite(Number(value))) arr.push(Number(value));
  };
  for (const r of data) {
    push(vals.ixg60, r.nst_ixg_per_60);
    push(vals.icf60, r.nst_icf_per_60);
    push(vals.hdcf60, r.nst_hdcf_per_60);
  }
  function muSig(arr: number[]) {
    if (!arr.length) return { mu: 0, sig: 1 };
    const mu = arr.reduce((a, b) => a + b, 0) / arr.length;
    const v =
      arr.reduce((a, b) => a + (b - mu) ** 2, 0) / Math.max(arr.length - 1, 1);
    return { mu, sig: Math.max(Math.sqrt(v), 1e-6) };
  }
  return {
    ixg60: muSig(vals.ixg60),
    icf60: muSig(vals.icf60),
    hdcf60: muSig(vals.hdcf60)
  };
}

// Window rates from game logs (sum counts / sum TOI -> per60)
export async function fetchSkillWindowRates(
  player_id: number,
  snapshot_date: string,
  nGames: number,
  options: { client?: any } = {}
): Promise<{
  ixg60: number | null;
  icf60: number | null;
  hdcf60: number | null;
  sourceDate: string | null;
  appearanceCount: number;
}> {
  const client = options.client ?? (supabase as any);
  const { data, error } = await client
    .from("player_stats_unified")
    .select("date, nst_ixg, nst_icf, nst_hdcf, nst_toi")
    .eq("player_id", player_id)
    .lte("date", snapshot_date)
    .order("date", { ascending: false })
    .limit(nGames);
  if (error) throw error;
  return summarizeScoreGameInputs(data ?? []);
}

function summarizeScoreGameInputs(data: readonly ScoreGameInput[]) {
  // Each count is pooled over the games where both it and NST ice time are
  // known (W2-1 F2): a missing count is unknown, never zero events.
  const pooled = { ixg: [0, 0], icf: [0, 0], hdcf: [0, 0] };
  for (const r of data) {
    const rowToi = Number(r.nst_toi);
    if (r.nst_toi == null || !Number.isFinite(rowToi) || rowToi <= 0) continue;
    (
      [
        ["ixg", r.nst_ixg],
        ["icf", r.nst_icf],
        ["hdcf", r.nst_hdcf]
      ] as const
    ).forEach(([key, raw]) => {
      const count = raw == null ? Number.NaN : Number(raw);
      if (!Number.isFinite(count)) return;
      pooled[key][0] += count;
      pooled[key][1] += rowToi;
    });
  }
  const per60 = ([count, toi]: number[]) =>
    toi > 0 ? (3600 * count) / toi : null;
  return {
    ixg60: per60(pooled.ixg),
    icf60: per60(pooled.icf),
    hdcf60: per60(pooled.hdcf),
    sourceDate:
      data[0]?.date == null ? null : String(data[0].date).slice(0, 10),
    appearanceCount: data.length
  };
}

function dateAgeDays(requestedDate: string, observedDate: string | null) {
  if (!observedDate) return null;
  const requestedMs = Date.parse(`${requestedDate}T00:00:00Z`);
  const observedMs = Date.parse(`${observedDate}T00:00:00Z`);
  if (!Number.isFinite(requestedMs) || !Number.isFinite(observedMs)) {
    return null;
  }
  return Math.round((requestedMs - observedMs) / 86_400_000);
}

export function buildScoreSourceCutoffs(args: {
  snapshotDate: string;
  playerStatsSourceDate: string | null;
  seasonId: number;
}) {
  return {
    version: SUSTAINABILITY_SCORE_PROVENANCE_VERSION,
    requested: {
      snapshot_date: args.snapshotDate
    },
    observed: {
      player_stats_unified: args.playerStatsSourceDate
    },
    derived: {
      sustainability_window_z: args.snapshotDate
    },
    scopes: {
      player_totals_unified_season_id: args.seasonId
    },
    age_days: {
      player_stats_unified: dateAgeDays(
        args.snapshotDate,
        args.playerStatsSourceDate
      )
    }
  };
}

function zClip(x: number | null, mu: number, sig: number, clip = 3): number | null {
  if (x === null) return null;
  const z = (x - mu) / Math.max(sig, 1e-6);
  return Math.max(-clip, Math.min(clip, z));
}

export type WeightConfig = {
  luck: { shp: number; oishp: number; ipp: number; ppshp: number };
  skill: { ixg60: number; icf60: number; hdcf60: number };
};

export const DEFAULT_WEIGHTS: WeightConfig = {
  luck: { shp: -1.2, oishp: -1.0, ipp: -0.8, ppshp: -0.4 },
  skill: { ixg60: 0.9, icf60: 0.7, hdcf60: 0.6 }
};

export function sigmoid(x: number) {
  return 1 / (1 + Math.exp(-x));
}

// Build the sustainability score for a single player + window
export async function buildScoreForPlayerWindow(
  season_id: number,
  player_id: number,
  snapshot_date: string,
  pg: PosGroup,
  window: { code: WindowCode; n: number },
  leagueSkill: {
    ixg60: { mu: number; sig: number };
    icf60: { mu: number; sig: number };
    hdcf60: { mu: number; sig: number };
  },
  weights: WeightConfig = DEFAULT_WEIGHTS,
  provenance?: { modelVersion: string; configHash: string }
) {
  // luck z's (pull from existing window z table)
  const { data: zrows, error } = await (supabase as any)
    .from("sustainability_window_z")
    .select("stat_code, eb_z")
    .eq("player_id", player_id)
    .eq("snapshot_date", snapshot_date)
    .eq("window_code", window.code)
    .in("stat_code", ["shp", "oishp", "ipp", "ppshp"]);
  if (error) throw error;
  const rates = await fetchSkillWindowRates(player_id, snapshot_date, window.n);
  return scoreWindow({ season_id, player_id, snapshot_date, pg, window: window.code,
    leagueSkill, weights, provenance, luck: zrows ?? [], rates });
}

export function scoreFrozenPlayerWindow(args: {
  season_id: number;
  player_id: number;
  snapshot_date: string;
  pg: PosGroup;
  window: WindowCode;
  leagueSkill: ReturnType<typeof summarizeSkillLeagueReference>;
  weights: WeightConfig;
  provenance: { modelVersion: string; configHash: string };
  luck: readonly ScoreLuckInput[];
  games: readonly ScoreGameInput[];
}) {
  return scoreWindow({ ...args, rates: summarizeScoreGameInputs(args.games) });
}

function scoreWindow(args: {
  season_id: number;
  player_id: number;
  snapshot_date: string;
  pg: PosGroup;
  window: WindowCode;
  leagueSkill: ReturnType<typeof summarizeSkillLeagueReference>;
  weights: WeightConfig;
  provenance?: { modelVersion: string; configHash: string };
  luck: readonly ScoreLuckInput[];
  rates: ReturnType<typeof summarizeScoreGameInputs>;
}) {
  const { season_id, player_id, snapshot_date, pg, window, leagueSkill, weights, provenance, rates } = args;
  const zmap: Record<string, number> = {};
  const rawZMap: Record<string, number> = {};
  const guardrailWarnings: string[] = [];
  for (const r of args.luck) {
    // A null or non-numeric window z is a missing input, not z = 0.
    if (r.eb_z == null || !Number.isFinite(Number(r.eb_z))) {
      guardrailWarnings.push(`guardrail_invalid_window_z_${r.stat_code}`);
      continue;
    }
    rawZMap[`z_${r.stat_code}`] = Number(r.eb_z);
    zmap[r.stat_code] = clampSustainabilityZScore(
      Number(r.eb_z),
      `window_z_${r.stat_code}`,
      guardrailWarnings
    );
  }
  const missingLuckStats = ["shp", "oishp", "ipp", "ppshp"].filter(
    (stat) => zmap[stat] == null
  );

  // skill z's
  const z_ixg = zClip(rates.ixg60, leagueSkill.ixg60.mu, leagueSkill.ixg60.sig);
  const z_icf = zClip(rates.icf60, leagueSkill.icf60.mu, leagueSkill.icf60.sig);
  const z_hdc = zClip(
    rates.hdcf60,
    leagueSkill.hdcf60.mu,
    leagueSkill.hdcf60.sig
  );

  const sRaw =
    weights.luck.shp * (zmap["shp"] ?? 0) +
    weights.luck.oishp * (zmap["oishp"] ?? 0) +
    weights.luck.ipp * (zmap["ipp"] ?? 0) +
    weights.luck.ppshp * (zmap["ppshp"] ?? 0) +
    weights.skill.ixg60 * (z_ixg ?? 0) +
    weights.skill.icf60 * (z_icf ?? 0) +
    weights.skill.hdcf60 * (z_hdc ?? 0);
  const missingSkillStats = (
    [["ixg60", z_ixg], ["icf60", z_icf], ["hdcf60", z_hdc]] as const
  )
    .filter(([, z]) => z === null)
    .map(([stat]) => stat);
  const modelVersion =
    provenance?.modelVersion ?? SUSTAINABILITY_SCORE_MODEL_VERSION;
  const configHash =
    provenance?.configHash ?? SUSTAINABILITY_SCORE_CONFIG_HASH;
  const components = {
    modelVersion,
    configHash,
    sourceCutoffs: buildScoreSourceCutoffs({
      snapshotDate: snapshot_date,
      playerStatsSourceDate: rates.sourceDate,
      seasonId: season_id
    }),
    warnings: [
      ...missingLuckStats.map((stat) => `missing_window_z_${stat}`),
      ...missingSkillStats.map((stat) => `missing_skill_window_${stat}`),
      ...(rates.sourceDate ? [] : ["missing_player_stats_source_date"]),
      ...guardrailWarnings
    ],
    fallbackFlags: {
      missing_luck_stats: missingLuckStats.length > 0,
      missing_skill_stats: missingSkillStats.length > 0
    },
    ...buildSustainabilityExtremeMetadata(rawZMap),
    z_shp: zmap["shp"] ?? 0,
    z_oishp: zmap["oishp"] ?? 0,
    z_ipp: zmap["ipp"] ?? 0,
    z_ppshp: zmap["ppshp"] ?? 0,
    z_ixg60: z_ixg,
    z_icf60: z_icf,
    z_hdcf60: z_hdc,
    weights
  };
  const guardedScore = applySustainabilityScoreGuardrails({
    sRaw,
    components
  });

  // Insufficient inputs (no luck or no skill component known): no score is
  // written, so no reader can show a fabricated neutral 50 (BC W1-9 A2).
  if (guardedScore.state === "blocked") {
    const noLuck = missingLuckStats.length === 4;
    const noSkill = missingSkillStats.length === 3;
    const exclusion = noLuck && noSkill ? "missing_luck_and_skill" :
      noLuck ? "missing_luck" : noSkill ? "missing_skill" : null;
    return { row: null, skipped: guardedScore.warnings, exclusion, sample: { rates, zmap } };
  }

  return {
    row: {
      player_id,
      season_id,
      snapshot_date,
      position_group: pg,
      window_code: window,
      s_raw: guardedScore.sRaw,
      s_100: guardedScore.s100,
      components: guardedScore.components,
      model_version: modelVersion,
      config_hash: configHash
    },
    skipped: null,
    exclusion: null,
    sample: { rates, zmap }
  };
}

export async function upsertScores(rows: any[], dry = false) {
  if (dry || !rows.length) return { inserted: 0, chunks: 0 };
  return upsertRowsInChunks({
    rows,
    upsert: (chunk) =>
      (supabase as any).from("sustainability_scores").upsert(chunk, {
        onConflict: "player_id,snapshot_date,window_code"
      })
  });
}

export default {
  fetchSkillLeagueRef,
  fetchSkillWindowRates,
  buildScoreForPlayerWindow,
  upsertScores,
  DEFAULT_WEIGHTS,
  sigmoid
};
