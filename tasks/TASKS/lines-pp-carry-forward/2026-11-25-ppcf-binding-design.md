# PP carry-forward (PPCF): design

> **DRAFT (2026-12-06).** The dry-run results in this folder (`2026-11-25-ppcf-season-dryrun.json`, `2026-11-25-ppcf-archive-pp-census.json`) are stale: `7b9493a91` added a time-bound no-cue path after they were made. No backfill is decided. The two proposed diffs are records only (their change is already in octoberBranch). The scripts (`web/scripts/ppcf-*.ts`) are drafts; do not run them without a new approved plan.


Status: draft for TJ approval, 2026-11-25. Rulings below are TJ's from this session's pop-ups unless marked **Claude's call**.

## Why

No PP1 or PP2 unit has ever carried to a team's next game in production. The carry code (`web/lib/lines/reconcile.ts`, `reconcilePP`) has never had eligible input:

- It only takes numbered, game-bound, in-game PP claims.
- In-game posts never name a date or opponent, so `bindLineGame` (`web/lib/lines/binding.ts:34`) stores each as `no_game_binding_evidence`.
- Practice and warm-up units never carry at all.
- The NHL on-ice observations (`officialPowerPlay.ts`) give the five skaters but no unit number and are not claims.

## Principles (TJ)

- The reporter supplies the unit number. NHL data verifies which five played together and never assigns PP1 or PP2.
- Explicit labels win. When a credible original lists two distinct complete units in order without labels, show the first as PP1 and the second as PP2 under our convention, and record that the labels came from list order. Never number a lone unlabeled group. Never flip labels on PP ice time, shift count or who went out first.
- Ambiguous cases stay unbound or unverified. A missing power play, or missing or inconclusive shifts, is not evidence of a change.
- Keep the staleness, roster, injury, scratch and correction safeguards. Frozen entry lineups are never rewritten.
- Local evidence stays separate from live acceptance. No polling, backfill, deployment or production changes without separate approval.

## The pieces, in proposed build order

### P1. In-game binding by clue (the root cause)

A `kind:"pp"`, `in_game` claim with an explicit unit number, five resolved skaters and a verified original publication time binds to a game only when all of these hold:

1. The team has exactly one live game at the original publication time. Relay or ingest time is never used.
2. The original post contains a **specific clue** that matches exactly one NHL power-play opportunity. A named penalty plus the player who drew it qualifies. A generic player mention does not, and neither does "the latest possible opportunity".
3. The same five skaters are on the ice together during that opportunity (from the official HTML on-ice report).

Anything ambiguous stays unbound. Reuse game-keyed NHL data that is already cached before fetching anything. When the feed is late or incomplete, the claim stays unbound with `nhl_corroboration_pending` for a later ordinary intake pass. Lines reads never do lookups.

**What gets stored on the claim:**
- `binding.status = "bound"` and the `scheduleIdentity`;
- evidence: the live game, the penalty and drawn-by event, the matched faceoff IDs, the HTML report URL and `nhl_verified_at`;
- `faceoff_before_publication: unverified`, unless an anchor from P2 proves it.

**Eligibility.** `eligibleClaim` (`reconcile.ts:15`) needs `explicit` and zero review reasons. So clue-plus-NHL corroboration counts as binding support for `explicit`, and the binder removes only `no_game_binding_evidence` and `binding_decision_unverified`.

**Label.** A credibly game-bound in-game report is "reporter-confirmed". That is a different thing from "game-verified personnel" (P4).

**Curtis test** (uses the retained resolved claim; a raw-text intake test follows once Codex's `c0508a4d` lands):
- Fixtures: the claim in `Documents/Codex/2026-11-23/luna-pp-club/game-pair.json`; the play-by-play in `Documents/Codex/2026-11-23/luna-assignment-comparison/nhl-response.json`; the on-ice report `web/lib/lines/fixtures/PL020356.HTM`, trimmed to the needed rows before committing (events 82 and 84: Nesterenko high-stick drawn by Malinski at 14:26 of P1; Hughes, Kadri, Lehkonen, Necas and Toews on the ice).
- Expected: bound to 2026020356 through normal intake, with no binding supplied by hand.
- Refusals: a wrong five; no clue; a clue matching a different opportunity; two live games; a delayed relay with no verified original time.

### P2. Clock anchors on existing live reads

On the game-state and play-by-play reads that already run, save the period, time remaining and actual UTC receipt time. There is no extra polling.

If an existing play-by-play read already contained the matching faceoff ID before the post was published, that proves the faceoff was recorded first and sets `faceoff_before_publication: verified`. A later read does not count, and neither does a same-clock snapshot without the event. Curtis stays unverified because no anchor existed for his game.

### P3. Next-game display and carry for 0397 (with P1)

For MTL–COL 2026020397:
- **PP1:** Hughes, Kadri, Lehkonen, Necas, Toews, marked "Carried forward from Nov 19", with Curtis's original URL and publication time. It is not presented as confirmed for this game.
- **PP2:** blank.
- **Beside PP1:** "Newer practice units differ", with Rawal's original source and both of his practice groups, marked "* Practice, not confirmed for this game". Nothing implies Makar is cleared.

Unbound practice evidence alone neither replaces nor suppresses the carried unit. The unit is reassessed when a credible game-specific report, a confirmed unavailability or game evidence arrives. The Rawal fixture is in `tasks/TASKS/lines-pp-carry-forward/rawal-2026-11-24-rows.json`, reconstructed from one approved read (relay text, ID and observed time; no original ID or time).

### P4. Practice and warm-up units: numbering, context and carry

- **Ordered but unlabeled lists** get PP1 and PP2 from list order (see Principles). The fixture is Hall's Nov 24 Flyers post. It isn't saved locally yet; getting it needs one approved read.
- **Session context.** Explicit context in the post wins. Otherwise use the team's schedule and game state: no game that day, or more than an hour before puck drop, means practice; the last hour before puck drop means warm-up. Both are recorded as inferred context.
- **Display and carry.** Practice and warm-up units display and carry marked "*" until corroborated.

### P5. Per-unit NHL verification and contradiction (shift data)

- Verify each unit separately: the exact five NHL IDs together on a clean PP deployment. Individual ice time or a fleeting change doesn't count. If only one unit matches, only that one is verified.
- After each game, retain the last supported units for the next game, with original credit and the staleness guard. Frozen entries are not rewritten.
- Sustained contradictory usage makes the old unit "uncertain". The new five show as unnumbered evidence unless a credible report supplies a label.
- Tests: reversed PP ice time (labels must not flip); one matching unit; no usable PP; a one-off substitution (no change); sustained changed personnel (uncertain).
- **Claude's call:** "clean deployment" and "sustained" need numeric thresholds. They will be proposed from held-out reporter-labelled games and brought to TJ before they are fixed in code.

## Approaches considered (binding)

- **A. Bind at intake, confirmed by NHL data. Chosen.**
- B. Bind on the live window alone. Rejected: no five-on-ice check.
- C. Re-check at every next-game read. Rejected: a lookup per read and no stored binding.

## Open items for the builder

- **Retry path.** Confirm whether ordinary intake reprocesses a stored source. The claim ID includes the binding, so confirm how a bound revision replaces the unbound one.
- **Schedule.** Confirm that 0356 (Nov 19) and 0397 (Nov 25) are consecutive Colorado games, since any game in between counts toward staleness.
- **Dependency.** Curtis's Hughes resolution comes from Codex's held `c0508a4d`, which is not in HEAD.
- **File ownership.** The dirty `lib/lines/{processor,service,types}.ts` and `lib/sources/*` changes belong to the alias lane. Coordinate before editing them.

### Builder answers (2026-11-25, P1+P3 build; local evidence only)

- **Retry path.** Ordinary intake does re-corroborate a stored source, but only when that source is processed again while its game is "near", meaning within ±2 days of the pass and in that pass's observed `states`. Nothing reprocesses old sources after that.
  - A bound result gets a new claim ID: `evidenceKey([unbound id, corroboration])`. `nhl_verified_at` is appended afterwards and is not in the ID.
  - Its `supersedes` names the earlier unbound or pending reading of the same original. `activeLineClaims` retires that reading through `isBindingUpgrade`, which needs the same capture identity, team, slot and five, with an unbound target. `mayReplace` is unchanged.
  - Curtis's production claim (game 0356, Nov 19) is no longer near. Binding it needs a separately approved replay.
- **Schedule.** `Documents/Codex/2026-11-23/luna-assignment-comparison/games.json` lists no Colorado game between 0356 (Nov 19) and the end of that dump. 0397 is absent from it, so "consecutive" is supported but not proven.
- **Open risk: schedule identity format.**
  - The claim stores the observed state's identity, `2026020356:2026-11-20T02:00:00Z:OK`, built from the NHL `startTimeUTC`.
  - At a 0397 read, the origin game is not a state candidate, so its identity comes from `fetchLineGames` as `id:<games.startTime>:OK`.
  - Production returns that timestamptz as `…+00:00`, so the strings differed and `reconcilePP` dropped the carry. Fixed locally (uncommitted): identities now compare through `sameScheduleIdentity` (same game, same state, same instant), and stored game state merges on the same instant.
- **Dependency.** The end-to-end test runs from a resolved intake fixture, not raw text. Raw-text intake still waits on Codex `c0508a4d`.

## TJ ruling 2026-11-25 evening (Silber WSH PP1 post; supersedes the clue requirement in P1)

Source post: x.com/sammisilber/status/2125747628642336776, 00:25:03Z Nov 26, "Justin Sourdif takes Jordan Kyrou's spot on PP1 / So Strome, Wilson, Sourdif, Chychrun, Ovechkin out there now". Live game PHI@WSH 2026020392 (P1 00:17–00:52Z). The exact five were on ice together on WSH PPs (penalty 119 at P1 4:03; again P1 9:18, P2 4:02). Next WSH game FLA@WSH 2026020406 (Nov 27 20:00Z).

- **Labels come from the latest confirmed tweet**: explicit PP1/PP2, else list order (first group PP1, second PP2). NHL shift/on-ice data only confirms that the groupings match; it never assigns or flips labels, whatever the PP TOI.
- **Session context by time** (team schedule + original publication time): no game that day → practice; game day, more than 1 h before puck drop → practice; within 1 h before puck drop → warm-up; in game → game lines, confirmed. Practice and warm-up units display and carry with an asterisk; in-game units carry as confirmed.
- **Carry**: units carry until a game with PP-unit shift combos exists. After that game, reconsider: if its PP groupings match, keep labels; if the personnel changed, re-evaluate (P5 thresholds still to be proposed).
- **Example (TJ)**: Hall's Nov 24 11:57 ET PHI practice post (x.com/JHallNBCS/status/2125272584715698191). PP1 Drysdale, Zegras, Michkov, Barkey, Martone; PP2 Bonk, Foerster, Konecny, Dvorak, Tippett. If PHI's next game shows those groupings, keep PP1/PP2 as listed even if PP2 had more PP TOI. With no new post between games, units confirmed in the previous game carry through the end of the next game, then are reconsidered.
- Claude's reading: TJ's "carry forward until" sentence is completed by the bullet that follows it ("until a game with PP unit shift chart combos exist"). A named penalty is no longer required for in-game binding; it remains optional extra evidence.
- Build path (TJ): a new session builds it on octoberBranch and aims to ship before FLA@WSH Friday 3 pm ET; diff and release SHA come to TJ before any push.

## Silber result 2026-11-26 (reprocess-assisted; PP1 withheld)

- The reprocess succeeded: `/api/v1/db/update-line-sources?tweetId=2125747628642336776&reprocess=true&date=2026-11-25` ran at 04:49:39Z with HTTP 200 and interpretation 2026-11-25.16.
- On the normal FLA@WSH read (GET `/api/v1/lines/projected?gameId=2026020406&teamId=15`, 04:54:05Z, HTTP 200), PP1 and PP2 still show "No applicable PP evidence". The decision is dated 15:44:30Z Nov 25. No Silber claim was stored.
- Cause: the intake held "Strome" and "Wilson" in `name_inference_review` as ambiguous surnames, so they never resolved. The PP reader read no unit.
- On release 7b9493a9, assigning the occurrence on /db saves the decision but does not feed it back into PP intake. Per TJ, the queue and alias rules stay as they are. The natural carry-forward receipt is tracked separately.
- Saved read: `tasks/TASKS/lines-pp-carry-forward/2026-11-26-0406-lines-read-reprocess-assisted.json`.
- 2026-11-26 08:32 ET: Codex resolved the two occurrence rows (Strome → 8478440, Wilson → 8476880), scoped to this post, with no global aliases. On 7b9493a9 a retry would still withhold PP1. `interpretSourceRoster` (`linesCccIngestion.ts:1988`) rebuilds the review from `inferTweetRosterNames` using only the text and the dated rosters, and never reads `lineup_unresolved_player_names`. The same two surnames would be held again. Retry not run.
