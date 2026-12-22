/** The day a copy was saved, in New York time, so an evening build isn't shown as tomorrow. */
export const savedCopyDate = (savedAt: string) =>
  new Date(savedAt).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "America/New_York" });
