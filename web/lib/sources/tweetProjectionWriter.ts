import { withGoalieWriter } from "./goalieWriterConnection";
import type { ProjectionReport } from "./projectedLineups";

type StoredReport = { report_key: string; payload: ProjectionReport };
type AppendRow = StoredReport & {
  team_id: number;
  game_id: number | null;
  report_date: string;
  published_at: string | null;
  received_at: string;
  interpretation_version: string;
};

export type TweetProjectionWriter = {
  append: (rows: AppendRow[]) => Promise<void>;
  acknowledge: (keys: string[], selectExact: (rows: StoredReport[]) => StoredReport[]) => Promise<void>;
};

export const nativeTweetProjectionWriter: TweetProjectionWriter = {
  async append(rows) {
    if (!rows.length) return;
    // This transaction must commit before the separate receipt transaction starts.
    await withGoalieWriter("ingest", async (client) => {
      await client.query(`
        insert into public.tweet_projection_reports
          (report_key, team_id, game_id, report_date, published_at, received_at, interpretation_version, payload)
        select report_key, team_id, game_id, report_date, published_at, received_at, interpretation_version, payload
        from jsonb_to_recordset($1::jsonb) as report(
          report_key text, team_id bigint, game_id bigint, report_date date, published_at timestamptz,
          received_at timestamptz, interpretation_version text, payload jsonb)
        on conflict (report_key) do nothing`,
        [JSON.stringify(rows)]);
    });
  },

  async acknowledge(keys, selectExact) {
    await withGoalieWriter("ingest", async (client) => {
      const { rows } = await client.query<StoredReport>(
        "select report_key, payload from public.tweet_projection_reports where report_key = any($1::text[])",
        [keys]);
      const exact = selectExact(rows);
      if (!exact.length) return;
      await client.query("select public.acknowledge_goalie_projection_commits_v1($1::jsonb)", [JSON.stringify(exact)]);
    });
  },
};
