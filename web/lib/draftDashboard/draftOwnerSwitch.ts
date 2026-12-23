/** On: each person's draft has its own storage names (draftOwner.ts).
 * To undo that, turn this off and release, rather than going back to an older build: the page then uses the shared names again and brings a
 * signed-in person's draft back to them. An older build can't: it would show an empty dashboard while the draft waits in the browser. */
export const DRAFTS_PER_PERSON: boolean = true;
