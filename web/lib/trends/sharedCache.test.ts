import { describe, expect, it } from "vitest";
import vercelConfig from "../../vercel.json";
import { trendsCacheControl } from "./sharedCache";

const at = (time: string) => trendsCacheControl(Date.parse(`2026-12-24T${time}Z`));
const NORMAL = "s-maxage=900, stale-while-revalidate=3600";
const SHORT = "s-maxage=60, stale-while-revalidate=0";

describe("trendsCacheControl", () => {
  it.each(["11:00:00", "11:06:30", "11:20:00", "12:00:00", "12:59:59"])(
    "shares for a minute at most while the day's rows are written (%s)",
    (time) => expect(at(time)).toBe(SHORT),
  );

  it.each(["13:00:00", "18:00:00", "23:59:59", "00:00:00", "09:45:00"])(
    "shares for 15 minutes and an hour more at %s",
    (time) => expect(at(time)).toBe(NORMAL),
  );

  it("never lets an earlier copy live into the window", () => {
    expect(at("10:00:00")).toBe("s-maxage=900, stale-while-revalidate=2700");
    expect(at("10:45:00")).toBe("s-maxage=900, stale-while-revalidate=0");
    expect(at("10:50:00")).toBe("s-maxage=600, stale-while-revalidate=0");
    expect(at("10:59:59")).toBe(SHORT);
  });

  it("covers every scheduled score job, with an hour to spare", () => {
    const jobs = vercelConfig.crons.filter(({ path }) =>
      path.startsWith("/api/v1/sustainability/rebuild-score"),
    );
    expect(jobs).toHaveLength(4);
    for (const { schedule } of jobs) {
      const [minute, hour] = schedule.split(" ").map(Number);
      const start = Date.UTC(2026, 11, 24, hour, minute);
      expect(trendsCacheControl(start)).toBe(SHORT);
      expect(trendsCacheControl(start + 60 * 60 * 1000)).toBe(SHORT);
    }
  });
});
