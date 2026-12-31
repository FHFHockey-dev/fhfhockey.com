import Link from "next/link";
import { useEffect, useMemo, useState } from "react";

import {
  DenseList,
  DenseListRow,
  ModuleState,
  StatusChip,
  TrendSparkline
} from "components/forge-command-center/CommandCenterShell";
import type { CommandCenterData } from "lib/dashboard/commandCenterData";
import {
  rankTopAddsCandidates,
  toTopAddsProjection,
  type TopAddsCandidateInput,
  type TopAddsMode
} from "lib/dashboard/topAddsRanking";
import { teamsInfo } from "lib/teamsInfo";
import { loadThisWeekAdds, type WeekAdds } from "lib/dashboard/thisWeekAdds";
import styles from "styles/ForgeCommandCenter.module.scss";

type TopAddsWatchlistProps = {
  module: CommandCenterData["modules"]["topAdds"];
  position: "all" | "f" | "d" | "g";
  addMode: TopAddsMode;
  playerHref: (playerId: number | string) => string;
  weekDate?: string;
  weekRequested?: boolean;
  onRequestWeek?: () => void;
};

type ProjectionRow = {
  player_id: number;
  player_name: string | null;
  team_name: string | null;
  position: string | null;
  g?: number | null;
  a?: number | null;
  pts: number | null;
  ppp: number | null;
  sog: number | null;
  hit: number | null;
  blk: number | null;
  uncertainty?: unknown;
};

type ProjectionResponse = {
  data?: ProjectionRow[];
};

type OwnershipPoint = {
  date: string;
  value: number;
};

type OwnershipTrendRow = {
  playerId?: number | null;
  name: string;
  headshot?: string | null;
  displayPosition?: string | null;
  teamFullName?: string | null;
  teamAbbrev?: string | null;
  latest: number;
  delta: number;
  sparkline?: OwnershipPoint[];
};

type OwnershipResponse = {
  selectedPlayers?: OwnershipTrendRow[];
  risers?: OwnershipTrendRow[];
  fallers?: OwnershipTrendRow[];
};

const MIN_OWNERSHIP = 25;
const MAX_OWNERSHIP = 75;
const MAX_ROWS = 5;

const normalizeName = (value: string | null | undefined) =>
  (value ?? "").trim().toLowerCase().replace(/\s+/g, " ");

const formatMetric = (value: number | null | undefined, digits = 1) =>
  value == null || Number.isNaN(value) ? "--" : value.toFixed(digits);

const formatSigned = (value: number | null | undefined) => {
  if (value == null || Number.isNaN(value)) return "--";
  return `${value > 0 ? "+" : ""}${value.toFixed(1)}`;
};

function getOwnershipRows(response: OwnershipResponse | null): OwnershipTrendRow[] {
  if (!response) return [];
  if (Array.isArray(response.selectedPlayers) && response.selectedPlayers.length > 0) {
    return response.selectedPlayers;
  }
  return [...(response.risers ?? []), ...(response.fallers ?? [])];
}

function resolveTeamAbbr(teamAbbrev: string | null | undefined, teamName: string | null | undefined) {
  if (teamAbbrev) return teamAbbrev.toUpperCase();
  const normalizedName = (teamName ?? "").trim().toLowerCase();
  if (!normalizedName) return null;
  return (
    Object.values(teamsInfo).find((team) => team.name.toLowerCase() === normalizedName)
      ?.abbrev ?? null
  );
}

function matchesPosition(position: string | null | undefined, filter: TopAddsWatchlistProps["position"]) {
  const normalized = (position ?? "").toUpperCase();
  if (filter === "all") return true;
  if (filter === "f") return !normalized.includes("D") && !normalized.includes("G");
  if (filter === "d") return normalized.includes("D");
  if (filter === "g") return normalized.includes("G");
  return true;
}

function TonightAddsWatchlist({
  module,
  position,
  addMode,
  playerHref
}: TopAddsWatchlistProps) {
  const candidates = useMemo(() => {
    const projections =
      ((module.data.forgePlayers as ProjectionResponse | null)?.data ?? []).filter(
        (row) => Number.isFinite(row.player_id)
      );
    const ownershipRows = getOwnershipRows(
      module.data.ownershipTrends as OwnershipResponse | null
    );
    const ownershipById = new Map<number, OwnershipTrendRow>();
    const ownershipByName = new Map<string, OwnershipTrendRow>();

    ownershipRows.forEach((row) => {
      if (row.playerId != null) ownershipById.set(row.playerId, row);
      ownershipByName.set(normalizeName(row.name), row);
    });

    const inputs = projections.flatMap<TopAddsCandidateInput>((row) => {
      if (!matchesPosition(row.position, position)) return [];
      const ownershipRow =
        ownershipById.get(row.player_id) ??
        ownershipByName.get(normalizeName(row.player_name));
      const ownership = ownershipRow?.latest ?? null;
      if (ownership == null || ownership < MIN_OWNERSHIP || ownership > MAX_OWNERSHIP) {
        return [];
      }

      return [
        {
          playerId: row.player_id,
          name: row.player_name ?? ownershipRow?.name ?? `Player ${row.player_id}`,
          team: ownershipRow?.teamAbbrev ?? ownershipRow?.teamFullName ?? row.team_name,
          teamAbbr: resolveTeamAbbr(ownershipRow?.teamAbbrev, row.team_name),
          position: row.position ?? ownershipRow?.displayPosition ?? null,
          headshot: ownershipRow?.headshot ?? null,
          ownership,
          ownershipTimeline: ownershipRow?.sparkline ?? [],
          delta: ownershipRow?.delta ?? null,
          // Missing heads stay null to the score (W3-2 D3). No schedule here,
          // so week mode is incomplete rather than a guessed game count.
          ...toTopAddsProjection(row),
          scheduleGamesRemaining: null,
          scheduleOffNightsRemaining: null,
          scheduleLabel: null
        }
      ];
    });

    return rankTopAddsCandidates(inputs, addMode).slice(0, MAX_ROWS);
  }, [addMode, module.data.forgePlayers, module.data.ownershipTrends, position]);

  const renderedModule =
    module.status === "ready" && candidates.length === 0
      ? { ...module, status: "empty" as const }
      : module;

  return (
    <ModuleState module={renderedModule}>
      <div className={styles.topAddsHeaderRow}>
        <StatusChip tone="good">Own {MIN_OWNERSHIP}-{MAX_OWNERSHIP}%</StatusChip>
        <StatusChip tone="live">{addMode === "tonight" ? "Adds 1D" : "Adds 5D"}</StatusChip>
      </div>
      <DenseList
        columns="34px minmax(0, 1.2fr) 52px 74px 70px 56px"
        aria-label="Top adds watchlist"
      >
        {candidates.map((candidate, index) => (
          <DenseListRow key={candidate.playerId}>
            <span>{index + 1}</span>
            <Link href={playerHref(candidate.playerId)} className={styles.playerListLink}>
              {candidate.headshot ? <img src={candidate.headshot} alt="" /> : null}
              <span>
                <strong>{candidate.name}</strong>
                <small>{candidate.teamAbbr ?? candidate.team ?? "--"} · {candidate.position ?? "--"}</small>
              </span>
            </Link>
            <span>{formatMetric(candidate.ownership, 0)}%</span>
            <TrendSparkline
              values={candidate.ownershipTimeline.map((point) => point.value)}
              tone={candidate.delta == null ? "neutral" : candidate.delta >= 0 ? "up" : "down"}
              label={`${candidate.name} ownership trend`}
            />
            <strong
              title={[
                candidate.score.total == null
                  ? `Expected FHFH points incomplete: missing ${candidate.score.missing.join(", ")}`
                  : "Expected FHFH default points over the games counted",
                candidate.score.lineLabel
              ].filter(Boolean).join(" · ")}
            >
              {candidate.score.total == null ? "inc." : formatMetric(candidate.score.total, 1)}
              {candidate.score.lineLabel ? <small> if he plays</small> : null}
            </strong>
            <StatusChip tone={candidate.delta == null ? "muted" : candidate.delta >= 0 ? "good" : "danger"}>
              {formatSigned(candidate.delta)}
            </StatusChip>
          </DenseListRow>
        ))}
      </DenseList>
    </ModuleState>
  );
}

/** The Tonight implementation remains intact; Week owns its separate three-source view. */
export default function TopAddsWatchlist(props: TopAddsWatchlistProps) {
  return props.addMode === "tonight" ? <TonightAddsWatchlist {...props} /> : <ThisWeekWatchlist {...props} />;
}
function ThisWeekWatchlist({ module, position, playerHref, weekDate, weekRequested, onRequestWeek }: TopAddsWatchlistProps) {
  const [loaded, setLoaded] = useState<{date:string; value:WeekAdds}|null>(null);
  useEffect(() => {
    if (!weekRequested || !weekDate) return;
    let active = true;
    setLoaded(null);
    void loadThisWeekAdds(weekDate, Date.now(), () => active).then(value => {
      if(active) setLoaded({date:weekDate,value});
    }).catch(() => {if(active) setLoaded({date:weekDate,value:{rows:[],failures:["schedule"],tooMany:false}});});
    return () => {active=false;};
  }, [weekRequested,weekDate]);
  const data=weekRequested && loaded?.date===weekDate ? loaded?.value : null;
  const movers=new Map(getOwnershipRows(module.data.ownershipTrends as OwnershipResponse|null).filter(r=>r.playerId!=null).map(r=>[r.playerId!,r]));
  const rows=(data?.rows??[]).filter(r=>matchesPosition(r.position,position)).map(r=>({...r,delta:movers.get(r.playerId)?.delta??null}))
    .sort((a,b)=>{
      if((a.total==null)!==(b.total==null))return a.total==null?1:-1;
      if(a.total!=null&&b.total!=null&&a.total!==b.total)return b.total-a.total;
      if (b.delta !== a.delta) {
        if (a.delta == null) return 1;
        if (b.delta == null) return -1;
        return b.delta - a.delta;
      }
      return a.ownership-b.ownership||a.playerId-b.playerId;
    }).slice(0,MAX_ROWS);
  return <>
    <div className={styles.topAddsHeaderRow}><StatusChip tone="good">Own 25-75%</StatusChip><StatusChip tone="live">This Week</StatusChip></div>
    {!weekRequested ? <button type="button" onClick={onRequestWeek}>Load This Week</button> : !data ? <p className={styles.panelText}>Loading this week…</p> : <>
      {data.failures.length>0 ? <p role="status" className={styles.moduleStateWarning}>Some forecasts could not be loaded. <small>{data.failures.join(", ")}</small></p> : null}
      {data.tooMany ? <p className={styles.moduleStateWarning}>Too many skaters to check.</p> : <>
        <DenseList columns="22px minmax(0, 1fr) 42px minmax(82px, 1fr) 42px" aria-label="This Week top adds watchlist">
          {rows.map((row,index)=><DenseListRow key={row.playerId}>
            <span>{index+1}</span>
            <Link href={playerHref(row.playerId)} className={styles.playerListLink}><span><strong>{row.name}</strong><small>{row.team} · {row.position}</small></span></Link>
            <span>{formatMetric(row.ownership,0)}%</span>
            <span>
              <strong>{row.unclear ? "team or game unclear" : row.total==null ? `${row.forecastGames} of ${row.games} games forecast` : `${formatMetric(row.total,1)} · ${row.games} ${row.games===1?"game":"games"}`}</strong>
              {!row.unclear && row.total==null ? <small>{row.conditional ? " If he plays" : row.incompleteHeads ? " Forecast incomplete" : " No forecast yet"}</small> : null}
              {!row.unclear && row.untimed>0 ? <small style={{display:"block"}}>{row.untimed} more without a start time</small> : null}
            </span>
            <StatusChip tone={row.delta==null?"muted":row.delta>=0?"good":"danger"}>{formatSigned(row.delta)}</StatusChip>
          </DenseListRow>)}
        </DenseList>
        {rows.length===0 ? <p className={styles.panelText}>No skaters match these filters right now.</p> : null}
        <p className={styles.panelText}>Only skaters with a forecast this week are listed.</p>
      </>}
    </>}
  </>;
}
