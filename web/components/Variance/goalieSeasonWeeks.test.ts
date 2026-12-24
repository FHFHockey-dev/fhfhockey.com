import { endOfDay, format, parseISO } from "date-fns";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  buildGoalieSeasonWeekOptions,
  parseSeasonLastDay
} from "./goalieSeasonWeeks";

// Every date case runs in each of these zones, whatever zone the machine is in.
const zones = [
  { zone: "UTC", winter: 0, summer: 0 },
  { zone: "America/New_York", winter: 300, summer: 240 },
  { zone: "America/Los_Angeles", winter: 480, summer: 420 }
];

const machineZone = process.env.TZ;
const useZone = (zone: string) => {
  beforeEach(() => {
    process.env.TZ = zone;
  });
  afterEach(() => {
    if (machineZone === undefined) delete process.env.TZ;
    else process.env.TZ = machineZone;
  });
};

// Without this, a runner that ignored the switch would repeat one zone.
describe.each(zones)("time zone switch to $zone", ({ zone, winter, summer }) => {
  useZone(zone);

  it("takes effect", () => {
    expect(new Date("2027-01-15T12:00:00Z").getTimezoneOffset()).toBe(winter);
    expect(new Date("2027-04-15T12:00:00Z").getTimezoneOffset()).toBe(summer);
  });
});

// Offline fixture shaped like the NHL season endpoint: opening day Tuesday
// 2025-10-07, last regular-season day Thursday 2026-04-16.
// Local midnights, so each case reads them in its own zone.
let seasonStart: Date;
let thursdayEnd: Date;
let sundayEnd: Date;
const readSeason = () => {
  seasonStart = parseISO("2025-10-07T00:00:00");
  thursdayEnd = parseISO("2026-04-16T00:00:00");
  sundayEnd = parseISO("2026-04-12T00:00:00");
};

const stamp = (date: Date) => format(date, "yyyy-MM-dd HH:mm:ss.SSS");

describe.each(zones)("buildGoalieSeasonWeekOptions in $zone", ({ zone }) => {
  useZone(zone);
  beforeEach(readSeason);

  it("keeps the final partial week (Mon 04/13 - Thu 04/16) and labels it partial", () => {
    const weeks = buildGoalieSeasonWeekOptions(seasonStart, thursdayEnd);

    expect(weeks.at(-2)?.label).toBe("Week 27 || 04/06/2026 - 04/12/2026");
    expect(weeks.at(-1)?.label).toBe(
      "Week 28 (partial) || 04/13/2026 - 04/16/2026"
    );
    // The partial week's window stops at the end of the season's last day.
    expect(stamp(weeks.at(-1)!.value.start)).toBe("2026-04-13 00:00:00.000");
    expect(stamp(weeks.at(-1)!.value.end)).toBe(stamp(endOfDay(thursdayEnd)));
  });

  it("covers every season day exactly once, with no gaps or overlaps", () => {
    const weeks = buildGoalieSeasonWeekOptions(seasonStart, thursdayEnd);

    expect(weeks[0].value.start).toEqual(seasonStart);
    weeks.slice(1).forEach((week, index) => {
      const previousEnd = weeks[index].value.end.getTime();
      expect(week.value.start.getTime()).toBe(previousEnd + 1);
    });
    expect(weeks.at(-1)!.value.end).toEqual(endOfDay(thursdayEnd));
  });

  it("keeps the whole last day when the season end carries a time of day", () => {
    const weeks = buildGoalieSeasonWeekOptions(
      seasonStart,
      parseISO("2026-04-16T22:30:00")
    );

    expect(weeks.at(-1)?.label).toBe(
      "Week 28 (partial) || 04/13/2026 - 04/16/2026"
    );
    expect(stamp(weeks.at(-1)!.value.end)).toBe("2026-04-16 23:59:59.999");
  });

  it("leaves full weeks unchanged and adds nothing when the season ends on a Sunday", () => {
    const weeks = buildGoalieSeasonWeekOptions(seasonStart, sundayEnd);

    expect(weeks).toHaveLength(27);
    expect(weeks[0].label).toBe("Week 1 || 10/07/2025 - 10/12/2025");
    expect(weeks[1].label).toBe("Week 2 || 10/13/2025 - 10/19/2025");
    expect(weeks.at(-1)?.label).toBe("Week 27 || 04/06/2026 - 04/12/2026");
    expect(stamp(weeks.at(-1)!.value.end)).toBe("2026-04-12 23:59:59.999");
    expect(weeks.filter((week) => week.label.includes("(partial)"))).toEqual(
      []
    );
  });
});

// The page's own read: parseISO(startDate) and parseSeasonLastDay(regularSeasonEndDate).
// The retained 2026-12-17 capture of api.nhle.com/stats/rest/en/season
// (forge-rso/f46-goalie-400/get1-season.json) gives 20262027 as
// startDate "2026-09-29T17:00:00", regularSeasonEndDate "2027-04-10T00:00:00".
describe.each(zones)("season end date forms in $zone", ({ zone }) => {
  useZone(zone);

  const lastWeekFor = (startDate: string, regularSeasonEndDate: string) =>
    buildGoalieSeasonWeekOptions(
      parseISO(startDate),
      parseSeasonLastDay(regularSeasonEndDate)
    ).at(-1)!;

  it.each([
    ["retained form", "2027-04-10T00:00:00"],
    ["date only", "2027-04-10"],
    ["UTC midnight", "2027-04-10T00:00:00Z"],
    ["UTC with milliseconds", "2027-04-10T00:00:00.000Z"]
  ])("2026-27 (%s %s) ends on Sat 04/10/2027", (_form, end) => {
    const week = lastWeekFor("2026-09-29T17:00:00", end);

    expect(week.label).toBe("Week 28 (partial) || 04/05/2027 - 04/10/2027");
    expect(stamp(week.value.end)).toBe("2027-04-10 23:59:59.999");
  });

  it.each([
    ["date only", "2027-04-16"],
    ["UTC midnight", "2027-04-16T00:00:00Z"]
  ])("a Friday end (%s %s) stays on Fri 04/16/2027", (_form, end) => {
    const week = lastWeekFor("2026-09-29T17:00:00", end);

    expect(week.label).toBe("Week 29 (partial) || 04/12/2027 - 04/16/2027");
    expect(stamp(week.value.end)).toBe("2027-04-16 23:59:59.999");
  });
});
