import type { FocusEvent } from "react";

/**
 * Browsers leave a focused heading where it is when only part of it shows, so half of it can sit behind the names.
 * Keyboard focus only: a click or tap leaves the table where the reader put it.
 */
export function showFocusedHeading(event: FocusEvent<HTMLElement>) {
  if (event.target.matches(":focus-visible")) event.target.scrollIntoView?.({ block: "nearest", inline: "nearest" });
}
