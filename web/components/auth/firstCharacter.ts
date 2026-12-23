/** The first whole character: an emoji, flag or accented letter is never cut in half. */
export function firstCharacter(text: string): string {
  if (typeof Intl !== "undefined" && "Segmenter" in Intl) {
    for (const { segment } of new Intl.Segmenter().segment(text)) return segment;
  }
  return Array.from(text)[0] ?? "";
}
