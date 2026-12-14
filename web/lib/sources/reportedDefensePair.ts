import type { RosterNameEntry } from "./lineupSourceIngestion";
import { breakIdentityTieByRole, normalizeIdentityName, positionSlotRole } from "./playerIdentity";
import { segmentPlayerRow, type EvidenceSpan } from "./tweetInterpretation";
import type { TweetRosterNameMatch } from "./tweetNameInference";

type Role = "es_forward" | "es_defense";
type ReportedRow = { role: Role; cells: Array<EvidenceSpan & { player: RosterNameEntry }>; disputed?: TweetRosterNameMatch };
export type ReportedLineupRows = Map<number, ReportedRow>;

/** Resolve only the specific printed cells corroborated by the surrounding even-strength lineup. */
export function reportedLineupRows(
  text: string, teamId: number, dated: ReadonlyMap<number, readonly RosterNameEntry[]>, reviews: TweetRosterNameMatch[],
  paragraphStarts?: ReadonlySet<number>,
): ReportedLineupRows {
  const proven: ReportedLineupRows = new Map();
  const ambiguous = reviews.filter(hit => hit.teamId === teamId && hit.reason === "ambiguous_name");
  if (!ambiguous.length) return proven;
  const roster = [...(dated.get(teamId) ?? [])];
  const localIds = new Set(roster.map(player => player.playerId));
  const otherIds = new Set<number>();
  for (const [otherTeam, players] of dated) {
    if (otherTeam !== teamId) for (const player of players) otherIds.add(player.playerId);
  }
  const rows = [...text.matchAll(/^[^\n]*/gm)];

  function readRow(row: RegExpExecArray, role: Role): ReportedRow | null {
    const value = row[0].trim();
    const fields = value.split(/[ \t]+(?:--|[-–—−])[ \t]+/u);
    if (fields.length !== (role === "es_defense" ? 2 : 3)) return null;
    const cells: ReportedRow["cells"] = [];
    let disputed: TweetRosterNameMatch | undefined;
    let cursor = 0;
    for (const name of fields) {
      const start = value.indexOf(name, cursor);
      cursor = start + name.length;
      const absolute = row.index + row[0].indexOf(value) + start;
      const key = normalizeIdentityName(name);
      const owners = roster.filter(player => player.teamId === teamId && normalizeIdentityName(player.lastName) === key);
      const player = owners.length === 1 ? owners[0] : breakIdentityTieByRole(owners, role);
      if (!player || positionSlotRole(player.position) !== role || owners.some(owner => otherIds.has(owner.playerId))) return null;
      if (roster.some(other => other.playerId !== player.playerId && ([...(other.aliases ?? []),
        ...(other.roleAliases ?? []).filter(alias => alias.role === role).map(alias => alias.alias)]
        .some(alias => normalizeIdentityName(alias) === key)))) return null;
      const overlaps = reviews.filter(hit => hit.start < absolute + name.length && absolute < hit.end);
      if (owners.length > 1) {
        const hit = overlaps[0];
        if (disputed || overlaps.length !== 1 || !hit || hit.reason !== "ambiguous_name" || hit.teamId !== teamId
          || hit.start !== absolute || hit.end !== absolute + name.length || hit.rawName !== name
          || !owners.every(owner => hit.candidatePlayerIds.includes(owner.playerId))
          || hit.candidatePlayerIds.some(id => !owners.some(owner => owner.playerId === id)
            && (localIds.has(id) || !otherIds.has(id)))) return null;
        disputed = hit;
      } else if (overlaps.length) return null;
      cells.push({ start, end: cursor, text: name, player });
    }
    return new Set(cells.map(cell => cell.player.playerId)).size === cells.length ? { role, cells, disputed } : null;
  }

  for (let i = 2; i + 2 < rows.length; i++) {
    const nativeBreak = paragraphStarts?.has(rows[i]!.index);
    if ((!nativeBreak && rows[i - 1]![0].trim()) || !rows[i]![0].trim()) continue;
    if (paragraphStarts?.has(rows[i + 1]!.index) || paragraphStarts?.has(rows[i + 2]!.index)) continue;
    const last = rows[i + 2]!;
    if (!ambiguous.some(hit => hit.start >= rows[i]!.index && hit.end <= last.index + last[0].length)) continue;
    const defense = rows.slice(i, i + 3).map(row => readRow(row, "es_defense"));
    if (defense.some(row => !row) || defense.filter(row => row?.disputed).length !== 1
      || new Set(defense.flatMap(row => row?.cells.map(cell => cell.player.playerId) ?? [])).size !== 6) continue;
    const pairIndex = defense.findIndex(row => row?.disputed);
    const pair = defense[pairIndex]!;
    const surname = normalizeIdentityName(pair.disputed!.rawName);

    let forwardLines = 0;
    const uncontestedLines: number[][] = [];
    const matchingLines: Array<[number, ReportedRow]> = [];
    let lastForward = i - 1;
    while (lastForward >= 0 && !rows[lastForward]![0].trim()) lastForward--;
    let firstForward = lastForward;
    while (firstForward > 0 && rows[firstForward - 1]![0].trim() && !paragraphStarts?.has(rows[firstForward]!.index)) firstForward--;
    for (let j = firstForward; j <= lastForward && j >= 0; j++) {
      const line = rows[j]!;
      const hits = segmentPlayerRow(line[0].trim(), roster, "es_forward");
      if (hits?.length !== 3 || !hits.every(hit => positionSlotRole(hit.player.position) === "es_forward")) continue;
      forwardLines++;
      const forward = readRow(line, "es_forward");
      if (forward && !forward.disputed) uncontestedLines.push(forward.cells.map(cell => cell.player.playerId));
      if (forward?.disputed && normalizeIdentityName(forward.disputed.rawName) === surname) matchingLines.push([line.index, forward]);
    }
    if (forwardLines < 2) continue;
    proven.set(rows[i + pairIndex]!.index, pair);
    // A complete forward line containing the same namesake has its own independently verified partners.
    // Require two additional forward lines; short rows, prose, and other occurrences keep their own holds.
    if (matchingLines.length !== 1) continue;
    const [lineStart, forward] = matchingLines[0]!;
    const players = forward.cells.map(cell => cell.player.playerId);
    if (uncontestedLines.some((one, i) => uncontestedLines.slice(i + 1).some(two =>
      new Set([...players, ...one, ...two]).size === 9))) proven.set(lineStart, forward);
  }
  return proven;
}
