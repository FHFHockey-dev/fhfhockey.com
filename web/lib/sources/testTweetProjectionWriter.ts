import type { TweetProjectionWriter } from "./tweetProjectionWriter";

/** Local fixtures inject a store explicitly. The route's runtime writer is native. */
export function testTweetProjectionWriter(database: any): TweetProjectionWriter {
  return {
    async append(rows) {
      const result = await database.from("tweet_projection_reports")
        .upsert(rows, { onConflict: "report_key", ignoreDuplicates: true });
      if (result.error) throw result.error;
    },
    async acknowledge(keys, selectExact) {
      const { data, error } = await database.from("tweet_projection_reports")
        .select("report_key,payload").in("report_key", keys);
      if (error) throw error;
      const exact = selectExact(data ?? []);
      if (!exact.length) return;
      const result = await database.rpc("acknowledge_goalie_projection_commits_v1", { p_reports: exact });
      if (result.error && !["PGRST202", "42883"].includes(String(result.error.code))) throw result.error;
    },
  };
}
