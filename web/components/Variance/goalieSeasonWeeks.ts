import {
  addDays,
  differenceInCalendarDays,
  eachWeekOfInterval,
  endOfDay,
  endOfWeek,
  format,
  min,
  parseISO
} from "date-fns";

export interface GoalieSeasonWeek {
  start: Date;
  end: Date;
}

export interface GoalieSeasonWeekOption {
  label: string;
  value: GoalieSeasonWeek;
}

// The regular season's last day from the NHL season row, read from its
// calendar-date part only, as local midnight. A trailing time or zone such as
// "T00:00:00Z" would otherwise land on the previous evening in North America.
export const parseSeasonLastDay = (regularSeasonEndDate: string): Date =>
  parseISO(regularSeasonEndDate.slice(0, 10));

// Monday-to-Sunday fantasy weeks from the season's first day to the regular
// season's last day. Week 1 starts on opening day; the last week ends on the
// season's last day and, when shorter than seven days, is labelled partial.
export const buildGoalieSeasonWeekOptions = (
  seasonStart: Date,
  seasonEnd: Date
): GoalieSeasonWeekOption[] => {
  const firstSunday = endOfWeek(seasonStart, { weekStartsOn: 1 });
  const firstWeek = {
    start: seasonStart,
    end: firstSunday
  };

  // Monday-start weeks, so the week holding the season's last day is kept
  // even when that day is not a Sunday.
  const lastSeasonMoment = endOfDay(seasonEnd);
  const remainingWeeks = eachWeekOfInterval(
    { start: addDays(firstSunday, 1), end: seasonEnd },
    { weekStartsOn: 1 }
  ).map((weekStart) => ({
    start: weekStart,
    end: min([endOfWeek(weekStart, { weekStartsOn: 1 }), lastSeasonMoment])
  }));

  const allWeeks = [firstWeek, ...remainingWeeks];
  const lastIndex = allWeeks.length - 1;

  return allWeeks.map((week, index) => {
    const partial =
      index > 0 &&
      index === lastIndex &&
      differenceInCalendarDays(week.end, week.start) < 6;
    return {
      label: `Week ${index + 1}${partial ? " (partial)" : ""} || ${format(
        week.start,
        "MM/dd/yyyy"
      )} - ${format(week.end, "MM/dd/yyyy")}`,
      value: week
    };
  });
};
