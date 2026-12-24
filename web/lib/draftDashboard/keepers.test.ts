import { describe, expect, it } from "vitest";

import {
  KEEPER_CONTRACT_VERSION,
  getNextOpenPick,
  materializeKeeperPicks,
  migrateKeeperEntries,
  parseKeeperImport,
  validateKeeperBatch,
  validateKeeperCandidate
} from "./keepers";

const context = {
  teamCount: 4,
  roundCount: 3,
  teamIds: ["Team 1", "Team 2", "Team 3", "Team 4"],
  playerIds: ["1", "2", "3", "4"]
};

describe("keeper contract", () => {
  it("creates a versioned valid keeper with a stable global pick", () => {
    expect(
      validateKeeperCandidate(
        { playerId: "1", teamId: "Team 2", round: 2, pickInRound: 3 },
        context
      )
    ).toEqual({
      ok: true,
      keeper: {
        version: KEEPER_CONTRACT_VERSION,
        status: "valid",
        cost: "pick",
        playerId: "1",
        teamId: "Team 2",
        round: 2,
        pickInRound: 3,
        pickNumber: 7
      }
    });
  });

  it("supports no-pick keepers without board coordinates and enforces capacity", () => {
    const result = validateKeeperCandidate(
      { playerId: "1", teamId: "Team 2", cost: "none" },
      { ...context, rosterCapacity: 2, teamRosterCounts: { "Team 2": 1 } },
    );
    expect(result).toEqual({
      ok: true,
      keeper: {
        version: KEEPER_CONTRACT_VERSION,
        status: "valid",
        cost: "none",
        playerId: "1",
        teamId: "Team 2",
      },
    });
    if (!result.ok) throw new Error("fixture failed");
    expect(materializeKeeperPicks([], [result.keeper])).toEqual([]);
    expect(
      validateKeeperCandidate(
        { playerId: "2", teamId: "Team 2", cost: "none" },
        {
          ...context,
          rosterCapacity: 1,
          teamRosterCounts: { "Team 2": 1 },
        },
      ),
    ).toMatchObject({ ok: false });
  });

  it("rejects invalid identities, bounds, duplicates, and completed picks", () => {
    const existing = validateKeeperCandidate(
      { playerId: "1", teamId: "Team 1", round: 1, pickInRound: 1 },
      context
    );
    if (!existing.ok) throw new Error("fixture failed");
    const result = validateKeeperCandidate(
      { playerId: "1", teamId: "Missing", round: 4, pickInRound: 5 },
      {
        ...context,
        keepers: [existing.keeper],
        draftedPlayers: [
          {
            playerId: "2",
            teamId: "Team 2",
            round: 2,
            pickInRound: 1,
            pickNumber: 5
          }
        ]
      }
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors).toEqual(
      expect.arrayContaining([
        "Keeper team is invalid.",
        "Round must be between 1 and 3.",
        "Pick must be between 1 and 4."
      ])
    );

    const conflict = validateKeeperCandidate(
      { playerId: "2", teamId: "Team 2", round: 1, pickInRound: 1 },
      { ...context, keepers: [existing.keeper] }
    );
    expect(conflict).toMatchObject({ ok: false });
  });

  it("materializes typed keeper picks and preserves only them on reset", () => {
    const valid = validateKeeperCandidate(
      { playerId: "1", teamId: "Team 1", round: 1, pickInRound: 1 },
      context
    );
    if (!valid.ok) throw new Error("fixture failed");
    const reset = materializeKeeperPicks([], [valid.keeper]);
    expect(reset).toEqual([
      expect.objectContaining({
        playerId: "1",
        pickNumber: 1,
        isKeeper: true,
        keeperVersion: KEEPER_CONTRACT_VERSION
      })
    ]);
    expect(
      materializeKeeperPicks(
        [
          ...reset,
          {
            playerId: "2",
            teamId: "Team 2",
            round: 1,
            pickInRound: 2,
            pickNumber: 2
          }
        ],
        [valid.keeper]
      )
    ).toHaveLength(2);
    expect(materializeKeeperPicks(reset, [])).toEqual([]);
    expect(getNextOpenPick(1, 8, [{ pickNumber: 1 }, { pickNumber: 2 }])).toBe(
      3
    );
  });

  it("migrates legacy persisted keepers into the current version", () => {
    expect(
      migrateKeeperEntries(
        [
          { playerId: 1, teamId: "Team 1", round: 2, pickInRound: 4 },
          { playerId: 1, teamId: "Team 2", round: 1, pickInRound: 1 }
        ],
        4
      )
    ).toEqual([
      expect.objectContaining({
        version: KEEPER_CONTRACT_VERSION,
        status: "valid",
        cost: "pick",
        playerId: "1",
        pickNumber: 8
      })
    ]);
  });

  it("parses JSON and CSV batches transactionally with row errors", () => {
    const json = parseKeeperImport(
      JSON.stringify([
        { playerId: "1", teamId: "Team 1", round: 1, pickInRound: 1 },
        { playerId: "2", teamId: "Team 2", round: 1, pickInRound: 2 }
      ])
    );
    expect(json).toMatchObject({ ok: true });
    if (!json.ok) return;
    expect(validateKeeperBatch(json.candidates, context)).toMatchObject({
      ok: true,
      keepers: [{ playerId: "1" }, { playerId: "2" }]
    });

    const csv = parseKeeperImport(
      "playerId,teamId,round,pickInRound\n1,Team 1,1,1\n1,Team 2,1,2"
    );
    if (!csv.ok) throw new Error("CSV fixture failed");
    expect(validateKeeperBatch(csv.candidates, context)).toMatchObject({
      ok: false,
      keepers: [],
      errors: [expect.stringContaining("Row 2")]
    });
  });

  it("imports mixed pick and no-pick costs with optional coordinates", () => {
    const csv = parseKeeperImport(
      "playerId,teamId,cost,round,pickInRound\n1,Team 1,pick,1,1\n2,Team 2,none,,",
    );
    if (!csv.ok) throw new Error("CSV fixture failed");
    expect(validateKeeperBatch(csv.candidates, context)).toMatchObject({
      ok: true,
      keepers: [
        { playerId: "1", cost: "pick", pickNumber: 1 },
        { playerId: "2", cost: "none", teamId: "Team 2" },
      ],
    });
  });
});

describe("pasted keeper imports", () => {
  const board = {
    teamCount: 3,
    roundCount: 3,
    teamIds: ["Team 1", "Team 2", "Team 3"],
    playerIds: ["1", "2", "3", "4"],
  };
  const candidates = (input: string) => {
    const parsed = parseKeeperImport(input);
    if (!parsed.ok) throw new Error(parsed.errors.join(" "));
    return parsed.candidates;
  };
  // DraftDashboard.importKeepers refuses the whole batch on this check once an ordinary pick has been made.
  const lockedAfterFirstPick = (input: string) =>
    candidates(input).some((candidate) => candidate.cost === "none");
  const json = (cost: unknown) => ({ playerId: "2", teamId: "Team 2", cost });
  const pick = { playerId: "1", teamId: "Team 1", round: 2, pickInRound: 3 };

  it.each(["none", "NONE", " NoNe ", ["None"]])(
    "locks a JSON batch holding a no-pick keeper written as %j",
    (cost) => {
      expect(candidates(JSON.stringify(json(cost)))[0].cost).toBe("none");
      expect(lockedAfterFirstPick(JSON.stringify([pick, json(cost)]))).toBe(true);
    },
  );

  it.each(["none", "NONE", " NoNe "])(
    "locks a CSV batch holding a no-pick keeper written as %j",
    (cost) => {
      expect(
        lockedAfterFirstPick(
          `playerId,teamId,cost,round,pickInRound\n1,Team 1,PICK,2,3\n2,Team 2,${cost},,`,
        ),
      ).toBe(true);
    },
  );

  it("before the first pick, a mixed batch uses one board slot", () => {
    const result = validateKeeperBatch(
      candidates(JSON.stringify([{ ...pick, cost: " Pick " }, json("NONE")])),
      board,
    );
    expect(result).toMatchObject({
      ok: true,
      keepers: [
        { playerId: "1", cost: "pick", pickNumber: 6 },
        { playerId: "2", cost: "none" },
      ],
    });
    expect(
      materializeKeeperPicks([], result.keepers).map((entry) => entry.pickNumber),
    ).toEqual([6]);
  });

  it.each(["", "  \n ", "[]", " [ ] ", "playerId,teamId,cost", "playerId,teamId\n\n"])(
    "refuses a paste with no keeper rows: %j",
    (input) => {
      expect(parseKeeperImport(input)).toEqual({
        ok: false,
        errors: ["Paste at least one keeper row."],
      });
    },
  );

  it("still accepts an empty keeper list in saved settings", () => {
    expect(validateKeeperBatch([], board)).toEqual({ ok: true, keepers: [], errors: [] });
  });

  it.each([
    JSON.stringify(pick),
    JSON.stringify({ ...pick, cost: null }),
    "playerId,teamId,round,pickInRound\n1,Team 1,2,3",
    "1,Team 1,2,3",
  ])("a row without a cost still costs its pick: %s", (input) => {
    expect(lockedAfterFirstPick(input)).toBe(false);
    expect(validateKeeperBatch(candidates(input), board)).toMatchObject({
      ok: true,
      keepers: [{ playerId: "1", cost: "pick", pickNumber: 6 }],
    });
  });

  it.each([
    ["an unknown cost", { ...pick, playerId: "2", pickInRound: 1, cost: "free" }, {}],
    ["an empty cost", { ...pick, playerId: "2", pickInRound: 1, cost: "" }, {}],
    ["a repeated player", { playerId: "1", teamId: "Team 2", cost: "NONE" }, {}],
    ["a taken pick", { ...pick, playerId: "2" }, {}],
    ["a full team", { playerId: "2", teamId: "Team 1", cost: "None" }, { rosterCapacity: 1 }],
  ])("rejects the whole batch and names the row for %s", (_name, row, limits) => {
    const result = validateKeeperBatch(candidates(JSON.stringify([pick, row])), {
      ...board,
      ...limits,
    });
    expect(result).toEqual({
      ok: false,
      keepers: [],
      errors: [expect.stringMatching(/^Row 2: /)],
    });
  });
});
