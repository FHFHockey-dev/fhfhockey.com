import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "lib/supabase/database-generated.types";

export type SustainabilityTrendScoreRow = {
  player_id: number;
  season_id: number;
  snapshot_date: string;
  position_group: string;
  window_code: string;
  s_raw: number | null;
  s_100: number | null;
  components: Record<string, unknown> | string | null;
};

export type SustainabilityTrendIdentity = {
  playerId: number;
  playerName: string | null;
  positionCode: string | null;
};

export type SustainabilityTrendHistoryPoint = {
  snapshot_date: string;
  s_100: number;
};

// Supabase returns at most 1,000 rows a request. One window's scores for one date
// fit in that, so they are sorted once instead of once per page.
const SCORE_PAGE_SIZE = 1000;
const IDENTITY_CHUNK_SIZE = 200;
const HISTORY_DAYS = 90;
// Scores are written daily. A few spare days cover missed ones.
const HISTORY_SPARE_DAYS = 4;

function uniquePlayerIds(rows: SustainabilityTrendScoreRow[]): number[] {
  return Array.from(
    new Set(
      rows
        .map((row) => Number(row.player_id))
        .filter((playerId) => Number.isFinite(playerId) && playerId > 0),
    ),
  );
}

function chunks<T>(values: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    result.push(values.slice(index, index + size));
  }
  return result;
}

export async function fetchSustainabilityTrendScores(
  client: SupabaseClient<Database>,
  args: {
    snapshotDate: string;
    windowCode: string;
    positionGroup?: "F" | "D";
  },
): Promise<SustainabilityTrendScoreRow[]> {
  const rows: SustainabilityTrendScoreRow[] = [];

  for (let offset = 0; ; offset += SCORE_PAGE_SIZE) {
    let query = client
      .from("sustainability_scores")
      .select(
        "player_id, season_id, snapshot_date, position_group, window_code, s_raw, s_100, components",
      )
      .eq("snapshot_date", args.snapshotDate)
      .eq("window_code", args.windowCode);

    if (args.positionGroup) {
      query = query.eq("position_group", args.positionGroup);
    }

    const { data, error } = await query
      .order("player_id", { ascending: true })
      .range(offset, offset + SCORE_PAGE_SIZE - 1);

    if (error) throw error;

    const page = (data ?? []) as SustainabilityTrendScoreRow[];
    rows.push(...page);
    if (page.length < SCORE_PAGE_SIZE) break;
  }

  return rows;
}

export async function fetchSustainabilityTrendIdentity(
  client: SupabaseClient<Database>,
  scoreRows: SustainabilityTrendScoreRow[],
  snapshotDate: string,
): Promise<Map<number, SustainabilityTrendIdentity>> {
  const playerIds = uniquePlayerIds(scoreRows);
  if (playerIds.length === 0) return new Map();

  const baselineMap = new Map<
    number,
    { playerName: string | null; positionCode: string | null }
  >();
  const canonicalMap = new Map<
    number,
    { playerName: string | null; positionCode: string | null }
  >();

  for (const playerIdChunk of chunks(playerIds, IDENTITY_CHUNK_SIZE)) {
    const { data, error } = await client
      .from("player_baselines")
      .select("player_id, player_name, position_code")
      .eq("snapshot_date", snapshotDate)
      .in("player_id", playerIdChunk);

    if (error) throw error;
    for (const row of data ?? []) {
      baselineMap.set(Number(row.player_id), {
        playerName: row.player_name ?? null,
        positionCode: row.position_code ?? null,
      });
    }
  }

  for (const playerIdChunk of chunks(playerIds, IDENTITY_CHUNK_SIZE)) {
    const { data, error } = await client
      .from("players")
      .select("id, fullName, position")
      .in("id", playerIdChunk);

    if (error) throw error;
    for (const row of data ?? []) {
      canonicalMap.set(Number(row.id), {
        playerName: row.fullName ?? null,
        positionCode: row.position ?? null,
      });
    }
  }

  return new Map(
    playerIds.map((playerId) => {
      const baseline = baselineMap.get(playerId);
      const canonical = canonicalMap.get(playerId);
      return [
        playerId,
        {
          playerId,
          playerName: canonical?.playerName ?? baseline?.playerName ?? null,
          positionCode:
            canonical?.positionCode ?? baseline?.positionCode ?? null,
        },
      ];
    }),
  );
}

function daysBefore(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() - days);
  return value.toISOString().slice(0, 10);
}

type HistoryRow = { player_id: number; snapshot_date: string; s_100: number };

/** Each request covers so few players that its rows fit in one page. */
async function fetchHistoryRows(
  client: SupabaseClient<Database>,
  args: { playerIds: number[]; windowCode: string; from: string; endDate: string },
): Promise<HistoryRow[]> {
  const rows: HistoryRow[] = [];
  const days =
    (Date.parse(args.endDate) - Date.parse(args.from)) / 86_400_000 + 1;
  const playersPerRequest = Math.max(
    1,
    Math.min(IDENTITY_CHUNK_SIZE, Math.floor((SCORE_PAGE_SIZE - 1) / days)),
  );
  for (const playerIdChunk of chunks(args.playerIds, playersPerRequest)) {
    const { data, error } = await client
      .from("sustainability_scores")
      .select("player_id, snapshot_date, s_100")
      .in("player_id", playerIdChunk)
      .eq("window_code", args.windowCode)
      .gte("snapshot_date", args.from)
      .lte("snapshot_date", args.endDate)
      .order("player_id", { ascending: true })
      .order("snapshot_date", { ascending: true })
      .range(0, SCORE_PAGE_SIZE - 1);
    if (error) throw error;
    rows.push(...((data ?? []) as HistoryRow[]));
  }
  return rows;
}

export async function fetchSustainabilityTrendHistory(
  client: SupabaseClient<Database>,
  args: {
    playerIds: number[];
    windowCode: string;
    endDate: string;
    points?: number;
  },
): Promise<Map<number, SustainabilityTrendHistoryPoint[]>> {
  const points = Math.max(2, Math.min(30, args.points ?? 10));
  const startDate = daysBefore(args.endDate, HISTORY_DAYS);
  const recentStart = daysBefore(args.endDate, points + HISTORY_SPARE_DAYS - 1);

  // Only the last few points are shown, so read the recent days first and go
  // back over the full 90 days only for players who don't have enough there.
  const recent = await fetchHistoryRows(client, { ...args, from: recentStart });
  const found = new Map<number, number>();
  for (const row of recent) {
    found.set(row.player_id, (found.get(row.player_id) ?? 0) + 1);
  }
  const older = await fetchHistoryRows(client, {
    playerIds: args.playerIds.filter((id) => (found.get(id) ?? 0) < points),
    windowCode: args.windowCode,
    endDate: daysBefore(recentStart, 1),
    from: startDate,
  });
  const rows = [...older, ...recent];

  const byPlayer = new Map<number, SustainabilityTrendHistoryPoint[]>();
  for (const row of rows) {
    const history = byPlayer.get(row.player_id) ?? [];
    history.push({
      snapshot_date: row.snapshot_date,
      s_100: row.s_100,
    });
    byPlayer.set(row.player_id, history.slice(-points));
  }
  return byPlayer;
}
