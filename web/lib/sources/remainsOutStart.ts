/**
 * News publishes "remains out" only for posts from this moment on. The job looks back 14 days, so without it the first
 * run after a release would publish older drafts at once (study owner, RULING-LINES.md B, limit 3). It must not lie before
 * the go-live: 2027-01-01, midnight in New York.
 */
export const REMAINS_OUT_SINCE = "2027-01-01T05:00:00.000Z";
