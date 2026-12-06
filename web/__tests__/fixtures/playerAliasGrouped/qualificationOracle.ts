import { createHash } from "node:crypto";

// Independently specified synthetic fixtures. Do not import handlers, parsers or query builders here.
const seasonId = 20262027;
const chosenPlayerId = 8499001;
const competingPlayerId = 8499002;
const bostonId = 6;
const montrealId = 8;
const aliasTime = "2026-12-04T18:00:00.200001Z";
const sequence = (count: number, first = 1) => Array.from({ length: count }, (_, index) => first + index);
const code = (ordinal: number) => String(ordinal).padStart(3, "0");
const uuid = (ordinal: number) => `00000000-0000-4000-8000-000000000${code(ordinal)}`;
const rowRevision = (ordinal: number) => `2026-12-04T18:00:00.000${code(ordinal)}Z`;
const newsKey = (ordinal: number) => `qualification-news:P${code(ordinal)}`;
const archiveClocks: Record<number, string> = {
  301: "2026-12-04T16:00:00.000000Z", 302: "2026-11-20T16:00:00.000000Z", 303: "2026-12-04T16:01:00.000000Z",
  304: "2026-11-22T16:00:00.000000Z", 305: "2026-11-13T16:00:00.000000Z", 306: "2026-11-13T16:05:00.000000Z",
  307: "2026-11-13T16:10:00.000000Z", 308: "2026-11-13T16:12:00.000000Z", 309: "2026-11-14T16:00:00.000000Z",
  310: "2026-11-13T16:15:00.000000Z",
};
const relayClock = "2026-12-04T17:05:00.000000Z";
function statusId(ordinal: number, publishedAt = archiveClocks[ordinal] ?? relayClock) {
  const milliseconds = BigInt(Date.parse(publishedAt)) - BigInt(1288834974657);
  return ((milliseconds << BigInt(22)) | BigInt(ordinal)).toString();
}

function retainedCapture(key: string, ordinal: number, body: string, publishedAt: string | null, quoted = false) {
  return {
    captureKey: key,
    sourceFamily: "line_source_snapshots",
    sourceKey: "qualification-fixture",
    captureRevision: `qualification:${key}:1`,
    originalStatusId: publishedAt ? statusId(ordinal, publishedAt) : `undated-${code(ordinal)}`,
    originalAuthor: "FixtureReporter",
    carrierStatusId: quoted ? statusId(ordinal + 400, relayClock) : publishedAt ? statusId(ordinal, publishedAt) : null,
    carrierAuthor: quoted ? "FixtureRelay" : "FixtureReporter",
    primaryTextSource: quoted ? "quoted_oembed" : "ifttt_text",
    originalRole: quoted ? "quoted" : "original",
    publishedAt,
    carrierPublishedAt: quoted ? relayClock : publishedAt,
    receivedAt: "2026-12-04T17:10:00.000000Z",
    originalBody: body,
    originalBodyByteLength: Buffer.byteLength(body),
    originalBodySha256: createHash("sha256").update(body, "utf8").digest("hex"),
    carrierBody: quoted ? "Relay of the credited report." : body,
  } as const;
}

function rosterRow(playerId: number, teamId: number, compatible: boolean) {
  return {
    playerId,
    teamId,
    seasonId,
    sweaterNumber: 0,
    created_at: "2026-10-01T12:00:00.000000Z",
    ended_at: compatible ? null : "2026-11-01T12:00:00.000000Z",
    is_current: compatible,
  };
}

function verifiedMembershipRow(playerId: number, teamId: number, compatible: boolean) {
  return {
    player_id: playerId,
    team_id: teamId,
    season_id: seasonId,
    membership_kind: "roster",
    source_url: `https://qualification.invalid/memberships/${playerId}/${teamId}`,
    verified_at: "2026-10-01T12:00:00.000000Z",
    expires_at: compatible ? null : "2026-11-01T12:00:00.000000Z",
  };
}

const roster = [rosterRow(chosenPlayerId, bostonId, true), rosterRow(competingPlayerId, montrealId, true)];
const datedRosterRevision = "qualification-dated-roster:1";
const candidates = [
  { playerId: chosenPlayerId, firstName: "Casey", lastName: "Mittelstadt", positionGroup: "F" },
  { playerId: competingPlayerId, firstName: "Luke", lastName: "Mittelstadt", positionGroup: "F" },
] as const;

function a1Mention(ordinal: number) {
  switch (ordinal) {
    case 1: return { queueTeamId: null, reportTeamId: bostonId, historical: false, text: "Boston's Mittelstadt may return tomorrow." };
    case 50: return { queueTeamId: bostonId, reportTeamId: bostonId, historical: false, text: "Boston's Mittelstadt may return tomorrow." };
    case 220:
    case 241: return { queueTeamId: bostonId, reportTeamId: bostonId, historical: false, text: "Boston's Mittelstadt may return tomorrow." };
    case 242: return { queueTeamId: bostonId, reportTeamId: bostonId, historical: true, text: "Mittelstadt played for Boston last year." };
    default:
      return ordinal % 2 === 0
        ? { queueTeamId: montrealId, reportTeamId: montrealId, historical: false, text: "Montréal's Mittelstadt may return tomorrow." }
        : { queueTeamId: null, reportTeamId: null, historical: false, text: "Mittelstadt may return tomorrow." };
  }
}

function a1CaptureOrdinal(row: number) {
  if (row === 50) return 61;
  if (row === 241) return 60;
  return Math.ceil(row / 4);
}

function a1Publication(capture: number) {
  if (capture === 61) return null;
  const minutesBeforeLatest = capture === 2 ? 0 : capture - 1;
  return new Date(Date.UTC(2026, 11, 4, 17, -minutesBeforeLatest)).toISOString();
}

function a1Capture(captureOrdinal: number, ordinals: readonly number[], publishedAt: string | null, changeP220 = false) {
  let body = "🏒 Swayman starts. Pastrnak's earlier injury is a separate report.";
  const mentions = ordinals.map(ordinal => {
    const mention = ordinal === 220 && changeP220
      ? { queueTeamId: montrealId, reportTeamId: montrealId, historical: false, text: "Montréal's Mittelstadt may return tomorrow." }
      : a1Mention(ordinal);
    const start = body.length + 1 + mention.text.indexOf("Mittelstadt");
    body += `\n${mention.text}`;
    return { ordinal, mention, start, end: start + "Mittelstadt".length };
  });
  const prior = retainedCapture(`a1:C${code(captureOrdinal)}`, captureOrdinal, body, publishedAt, captureOrdinal === 55);
  const capture = changeP220 ? { ...prior, captureRevision: `${prior.captureRevision.slice(0, -1)}2` } : prior;
  return {
    capture,
    rows: mentions.map(({ ordinal, mention, start, end }) => ({
      id: uuid(ordinal),
      label: `P${code(ordinal)}`,
      revision: rowRevision(ordinal),
      rawName: "Mittelstadt",
      normalizedName: ordinal === 8 ? "" : " mittelstadt ",
      status: "pending",
      captureKey: capture.captureKey,
      seasonId,
      teamId: mention.queueTeamId,
      reportTeamId: mention.reportTeamId,
      role: "F",
      historical: mention.historical,
      span: { start, end, unit: "UTF-16", literal: "Mittelstadt" },
      datedRosterRevision,
      newsKey: newsKey(ordinal),
    })),
  };
}

const a1Captures = sequence(61).map(capture => a1Capture(
  capture,
  sequence(241).filter(row => a1CaptureOrdinal(row) === capture),
  a1Publication(capture),
));
const a1Arrival = a1Capture(62, [242], "2026-12-04T16:59:30.000000Z");
const amendedP220 = a1Capture(55, [217, 218, 219, 220], a1Publication(55), true);
const changedP220 = {
  ...amendedP220.rows[3],
  revision: "2026-12-04T18:03:00.000001Z",
  teamId: montrealId,
  reportTeamId: montrealId,
  datedRosterRevision: "qualification-dated-roster:2",
};

export const a1Inventory = {
  snapshot: "qualification-a1:S0",
  normalizedName: "mittelstadt",
  selectedPlayerId: chosenPlayerId,
  selectedTeamId: bostonId,
  rows: a1Captures.flatMap(({ rows }) => rows),
  captures: a1Captures.map(({ capture }) => capture),
  roster,
  candidates,
  arrival: { row: a1Arrival.rows[0], capture: a1Arrival.capture },
  changedP220,
  changedP220Capture: amendedP220.capture,
} as const;

const baselineOrder = [...sequence(49), ...sequence(190, 51), 241, 50];
const s0Eligible = [1, 220, 241];
const rePreviewEligible = [1, 241];
const initialHolds = [...sequence(48, 2), ...sequence(169, 51), ...sequence(20, 221)];
const initialHoldReasons = initialHolds.map(ordinal => ({ id: uuid(ordinal), reason: ordinal % 2 === 0 ? "incompatible-team" : "unknown-team" }));
const baselineCollateral = { starter: "Swayman", injurySubject: "Pastrnak", visibility: "published", claim: "conditional" };

function readerEffects(ordinals: readonly number[]) {
  return ordinals.map(ordinal => ({
    id: uuid(ordinal),
    news: { key: newsKey(ordinal), playerLink: { before: null, after: chosenPlayerId }, collateral: baselineCollateral },
    lines: { outcome: "excluded", reason: "no-applicable-slot", readerChanges: 0 },
  }));
}

function expectedWrites(ordinals: readonly number[]) {
  return {
    decisions: Number(ordinals.length > 0),
    targetIds: ordinals.map(uuid),
    jobTargetIds: ordinals.map(uuid),
    aliasWrites: 0,
    readerEffects: readerEffects(ordinals),
    archiveTargetIds: [],
  };
}

export const a1Oracle = {
  groups: 1,
  pageSizes: { 50: [50, 50, 50, 50, 41], 200: [200, 41] },
  s0: {
    orderedIds: baselineOrder.map(uuid),
    captureKeys: sequence(61).map(ordinal => `a1:C${code(ordinal)}`),
    revisionsById: Object.fromEntries(sequence(241).map(ordinal => [uuid(ordinal), rowRevision(ordinal)])),
    approved: [{ id: uuid(1), revision: rowRevision(1) }, { id: uuid(220), revision: rowRevision(220) }, { id: uuid(241), revision: rowRevision(241) }],
    eligibleIds: s0Eligible.map(uuid),
    held: initialHoldReasons,
    unavailable: [{ id: uuid(50), reason: "missing-original-publication" }],
    unchangedIds: [],
  },
  arrivalOnly: {
    writes: expectedWrites([1, 220, 241]),
    retainedOpenIds: [...initialHolds, 50, 242].map(uuid),
    unchangedTargetIds: [...initialHolds, 50, 242].map(uuid),
    addedHold: { id: uuid(242), reason: "historical-target" },
  },
  changedOffPage: {
    staleId: uuid(220),
    conflict: "stale-preview",
    writes: expectedWrites([]),
    retainedOpenIds: [...sequence(241), 242].map(uuid),
    rePreview: {
      orderedIds: [...sequence(8), 242, ...sequence(41, 9), ...sequence(190, 51), 241, 50].map(uuid),
      approved: [{ id: uuid(1), revision: rowRevision(1) }, { id: uuid(241), revision: rowRevision(241) }],
      eligibleIds: rePreviewEligible.map(uuid),
      held: [...initialHoldReasons, { id: uuid(220), reason: "conflicting-team-evidence", revision: "2026-12-04T18:03:00.000001Z" }, { id: uuid(242), reason: "historical-target", revision: rowRevision(242) }],
      unavailable: [{ id: uuid(50), reason: "missing-original-publication" }],
      writes: expectedWrites([1, 241]),
      retainedOpenIds: [...initialHolds, 50, 220, 242].map(uuid),
      unchangedTargetIds: [...initialHolds, 50, 220, 242].map(uuid),
    },
  },
} as const;

const capProofTime = "2026-12-04T16:00:00.000000Z";
const capGroup = { rawName: "Limit", normalizedName: "limit", teamId: bostonId, seasonId, role: "F", publishedAt: capProofTime };
const capDependent = { ...capGroup, id: uuid(701), revision: rowRevision(701) };
const capUnaffected = { ...capGroup, id: uuid(702), revision: rowRevision(702), rawName: "Proof", normalizedName: "proof" };
const capWinner = 8499350;
const candidateChallenger = 8499850;
const membershipChallenger = 8499600;
const unaffectedPlayerId = 8499851;
const candidatePlayerIds = sequence(500, capWinner);
const membershipPlayerIds = sequence(250, capWinner);
const candidateDirectory = (ids: readonly number[]) => ids.map(playerId => ({ playerId, firstName: `Player ${playerId}`, lastName: "Limit", positionGroup: "F" }));

function membershipRows<T>(build: (playerId: number, teamId: number, compatible: boolean) => T) {
  return membershipPlayerIds.flatMap(playerId => [6, 8, 10, 12].map(teamId => build(playerId, teamId, playerId === capWinner && teamId === bostonId)));
}

function limitOracle(challenger: number) {
  return {
    complete: {
      dependent: { id: uuid(701), status: "eligible", playerId: capWinner },
      unaffected: { id: uuid(702), status: "eligible", playerId: unaffectedPlayerId },
    },
    over: {
      dependent: { id: uuid(701), status: "held", reason: "ambiguous-dated-membership", compatiblePlayerIds: [capWinner, challenger] },
      unaffected: { id: uuid(702), status: "eligible", playerId: unaffectedPlayerId },
    },
    finalPageUnavailable: {
      dependent: { id: uuid(701), status: "unavailable", reason: "evidence-page-unreadable", targetWrites: [] },
      unaffected: { id: uuid(702), status: "eligible", playerId: unaffectedPlayerId },
    },
  };
}

export const a1EvidenceCaps = {
  dependent: capDependent,
  unaffected: {
    row: capUnaffected,
    candidate: { playerId: unaffectedPlayerId, firstName: "Independent", lastName: "Proof", positionGroup: "F" },
    rosters: [rosterRow(unaffectedPlayerId, bostonId, true)],
    verifiedMemberships: [verifiedMembershipRow(unaffectedPlayerId, bostonId, true)],
  },
  candidateIds: {
    atLimit: candidateDirectory(candidatePlayerIds),
    finalPage: candidateDirectory([candidateChallenger]),
    rosterAtLimit: [rosterRow(capWinner, bostonId, true)],
    rosterForFinalPage: [rosterRow(candidateChallenger, bostonId, true)],
    oracle: limitOracle(candidateChallenger),
  },
  roster: {
    candidates: candidateDirectory([...membershipPlayerIds, membershipChallenger]),
    atLimit: membershipRows(rosterRow),
    finalPage: [rosterRow(membershipChallenger, bostonId, true)],
    oracle: limitOracle(membershipChallenger),
  },
  verifiedMemberships: {
    candidates: candidateDirectory([...membershipPlayerIds, membershipChallenger]),
    atLimit: membershipRows(verifiedMembershipRow),
    finalPage: [verifiedMembershipRow(membershipChallenger, bostonId, true)],
    oracle: limitOracle(membershipChallenger),
  },
} as const;

const a4Current = retainedCapture("a4:pending-current", 301, "J. Sample may return for Boston tomorrow.", "2026-12-04T16:00:00.000000Z");
const a4Older = retainedCapture("a4:pending-older", 302, "J. Sample may return for Boston tomorrow.", "2026-11-20T16:00:00.000000Z", true);
const a4Hold = retainedCapture("a4:pending-held", 303, "J. Sample may return tomorrow.", "2026-12-04T16:01:00.000000Z");
const olderOriginal = retainedCapture("a4:archive-covered", 304, "J. Sample may return for Boston tomorrow.", "2026-11-22T16:00:00.000000Z");
const a4Sentinel = {
  capture: olderOriginal,
  target: { captureKey: "a4:archive-covered", revision: "qualification:a4:archive-covered:1", originalStatusId: statusId(304), start: 0, end: 9, unit: "UTF-16", literal: "J. Sample" },
  currentReader: { playerId: null, edition: "qualification-a4:archive-covered:edition-1", visibility: "published" },
  approval: "unapproved",
} as const;
const a4Rows = [a4Current, a4Older, a4Hold].map((capture, index) => ({
  id: uuid(301 + index),
  revision: rowRevision(301 + index),
  captureKey: capture.captureKey,
  seasonId,
  rawName: "J. Sample",
  normalizedName: "j. sample",
  role: "F",
  status: "pending",
  teamId: index < 2 ? bostonId : null,
  reportTeamId: index < 2 ? bostonId : null,
  span: { start: 0, end: 9, unit: "UTF-16", literal: "J. Sample" },
  datedRosterRevision,
  newsKey: newsKey(301 + index),
}));

// Archive results are fixed and independent of the production archive adapter. The pending test only needs coverageStub.
export const a4PendingOutage = {
  snapshot: "qualification-a4:S0",
  rows: a4Rows,
  captures: [a4Current, a4Older, a4Hold],
  candidates: [{ playerId: chosenPlayerId, firstName: "Jordan", lastName: "Sample", positionGroup: "F" }],
  roster: [rosterRow(chosenPlayerId, bostonId, true)],
  proposedRule: { rawName: "J. Sample", normalizedName: "j. sample", playerId: chosenPlayerId, seasonId, teamId: bostonId, positionGroup: "F", effectiveAt: aliasTime },
  archiveOnlySentinel: a4Sentinel,
  coverageStub: {
    status: "incomplete",
    covered: [{ sourceKey: "qualification-fixture", from: "2026-11-16", through: "2026-11-30", highWater: olderOriginal.originalStatusId, knownMatchCount: 1 }],
    unchecked: [{ sourceKey: "qualification-fixture", from: "2026-11-01", through: "2026-11-15", highWater: statusId(310), unknownMatchCount: null, reason: "archive-partition-unavailable" }],
    knownUnapproved: [a4Sentinel.target],
  },
  oracle: {
    orderedIds: [303, 301, 302].map(uuid),
    approved: [{ id: uuid(301), revision: rowRevision(301) }, { id: uuid(302), revision: rowRevision(302) }],
    held: [{ id: uuid(303), reason: "unknown-team" }],
    pendingOnly: expectedWrites([301, 302]),
    saveAndApply: { ...expectedWrites([301, 302]), aliasWrites: 1 },
    retainedOpenIds: [uuid(303)],
    unchangedArchive: a4Sentinel,
  },
} as const;

const a4RestoredRepeated = retainedCapture("a4:restored-repeated", 305, "J. Sample skated. J. Sample may return tomorrow for Boston.", "2026-11-13T16:00:00.000000Z");
const a4PlayerLinked = retainedCapture("a4:restored-other-spelling", 306, "Jordan Sample may return for Boston tomorrow.", "2026-11-13T16:05:00.000000Z");
const a4UnrelatedPlayerLink = retainedCapture("a4:restored-unrelated", 307, "The Bruins won their previous game.", "2026-11-13T16:10:00.000000Z");
const a4CarrierOnly = {
  ...retainedCapture("a4:restored-carrier-only", 308, "A different player may return for Boston tomorrow.", "2026-11-13T16:12:00.000000Z", true),
  carrierBody: "J. Sample was discussed in the relay.",
};
const a4LateOriginal = {
  ...retainedCapture("a4:restored-late", 309, "J. Sample may return for Boston tomorrow.", "2026-11-14T16:00:00.000000Z", true),
  receivedAt: "2026-12-05T17:10:00.000000Z",
};
const a4Incidental = retainedCapture("a4:restored-incidental", 310, "CJ. Sampler is an unrelated source credit.", "2026-11-13T16:15:00.000000Z");
const a4LateOriginalDuplicate = { ...a4LateOriginal, captureKey: "a4:restored-late-duplicate", carrierStatusId: statusId(810) };

export const a4ArchiveRestoration = {
  corpus: [
    { capture: olderOriginal, linkedPlayerId: null, pendingId: null },
    { capture: a4Older, linkedPlayerId: null, pendingId: uuid(302) },
    { capture: a4RestoredRepeated, linkedPlayerId: null, pendingId: null },
    { capture: a4PlayerLinked, linkedPlayerId: chosenPlayerId, pendingId: null },
    { capture: a4UnrelatedPlayerLink, linkedPlayerId: chosenPlayerId, pendingId: null },
    { capture: a4CarrierOnly, linkedPlayerId: null, pendingId: null },
    { capture: a4LateOriginal, linkedPlayerId: null, pendingId: null },
    { capture: a4LateOriginalDuplicate, linkedPlayerId: null, pendingId: null },
    { capture: a4Incidental, linkedPlayerId: null, pendingId: null },
  ],
  oracle: {
    checkedCaptureKeys: ["a4:archive-covered", "a4:pending-older", "a4:restored-repeated", "a4:restored-other-spelling", "a4:restored-unrelated", "a4:restored-carrier-only", "a4:restored-late", "a4:restored-late-duplicate", "a4:restored-incidental"],
    discovered: [
      { captureKeys: ["a4:archive-covered"], originalStatusId: statusId(304), revision: "qualification:a4:archive-covered:1", span: [0, 9], outcome: "unapproved-archive-only" },
      { captureKeys: ["a4:pending-older"], originalStatusId: statusId(302), revision: "qualification:a4:pending-older:1", span: [0, 9], outcome: "approved-pending-overlap" },
      { captureKeys: ["a4:restored-repeated"], originalStatusId: statusId(305), revision: "qualification:a4:restored-repeated:1", span: [0, 9], outcome: "unapproved-archive-only" },
      { captureKeys: ["a4:restored-repeated"], originalStatusId: statusId(305), revision: "qualification:a4:restored-repeated:1", span: [18, 27], outcome: "unapproved-archive-only" },
      { captureKeys: ["a4:restored-other-spelling"], originalStatusId: statusId(306), revision: "qualification:a4:restored-other-spelling:1", span: [0, 13], outcome: "unchanged-correct-player" },
      { captureKeys: ["a4:restored-late", "a4:restored-late-duplicate"], originalStatusId: statusId(309), revision: "qualification:a4:restored-late:1", span: [0, 9], outcome: "unapproved-archive-only" },
    ],
    excluded: [
      { captureKey: "a4:restored-unrelated", reason: "unrelated-player-linked-post" },
      { captureKey: "a4:restored-carrier-only", reason: "spelling-in-carrier-only" },
      { captureKey: "a4:restored-incidental", reason: "no-exact-token-match" },
    ],
    archiveWritesBeforeSeparateApproval: [],
  },
} as const;
