import { verifiedOriginalTweetUrl } from "lib/sources/projectedLineups";
import type { TweetNewsAutomationReviewRow } from "lib/sources/tweetNewsAutomation";

type AuthorRow = Pick<TweetNewsAutomationReviewRow, "source_table" | "source_row_key" | "tweet_id" | "source_handle" | "source_url" | "tweet_url">;
type Capture = {
  capture_key: string; tweet_id: string; source_handle: string | null; source_url: string | null; tweet_url: string | null;
  wrapper_status: unknown; wrapper_id: unknown; wrapper_url: unknown; wrapper_author: unknown;
};

const columns = [
  "capture_key", "tweet_id", "source_url", "tweet_url", "source_handle",
  "wrapper_status:raw_payload->linesCccOembed->wrapper->status",
  "wrapper_id:raw_payload->linesCccOembed->wrapper->tweetId",
  "wrapper_url:raw_payload->linesCccOembed->wrapper->sourceTweetUrl",
  "wrapper_author:raw_payload->linesCccOembed->wrapper->authorHandle",
].join(",");

function agrees(row: AuthorRow, capture: Capture): boolean {
  const author = typeof row.source_handle === "string" && row.source_handle.replace(/^@/, "").toLowerCase();
  const id = row.tweet_id;
  if (!author || !/^\w{1,15}$/.test(author) || !id || !/^\d{15,20}$/.test(id)) return false;
  const source = "https://x.com/" + author + "/status/" + id;
  const named = (value: unknown) => typeof value === "string" && verifiedOriginalTweetUrl(value)?.toLowerCase() === source;
  const handle = (value: unknown) => typeof value === "string" && value.replace(/^@/, "").toLowerCase() === author;

  // Sync can derive both retained handles from the URL. Only the separately stored wrapper can confirm them.
  return capture.wrapper_status === "success" && capture.wrapper_id === id && handle(capture.wrapper_author)
    && named(capture.wrapper_url) && capture.tweet_id === id && handle(capture.source_handle)
    && named(capture.source_url) && named(row.source_url) && capture.tweet_url === row.tweet_url
    && (row.tweet_url === "https://twitter.com/i/web/status/" + id || named(row.tweet_url));
}

// Input is limited to otherwise publishable skater proposals. Nothing from the capture leaves this function.
export async function verifiedSkaterAuthors<T extends AuthorRow>(supabase: any, rows: T[]): Promise<Set<T>> {
  const accepted = new Set<T>();
  if (!rows.length) return accepted;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  const deadline = new Promise<null>(resolve => {
    timer = setTimeout(() => { resolve(null); controller.abort(); }, 1200);
  });
  try {
    await Promise.all(["lines_ccc", "line_source_snapshots"].map(async table => {
      const pending = rows.filter(row => row.source_table === table && row.source_row_key);
      if (!pending.length) return;
      const keys = [...new Set(pending.map(row => row.source_row_key!))];
      try {
        const result = await Promise.race([deadline, supabase.from(table).select(columns)
          .in("capture_key", keys).abortSignal(controller.signal)]);
        if (!result || result.error || !Array.isArray(result.data)) return;
        const unique = new Map<string, Capture | null>();
        for (const capture of result.data as Capture[]) {
          if (!capture || typeof capture.capture_key !== "string") continue;
          unique.set(capture.capture_key, unique.has(capture.capture_key) ? null : capture);
        }
        for (const row of pending) {
          const capture = unique.get(row.source_row_key!);
          if (capture && agrees(row, capture)) accepted.add(row);
        }
      } catch {
        // A failure on this table must leave the other table and the ordinary News job usable.
      }
    }));
  } finally {
    clearTimeout(timer!);
  }
  return accepted;
}
