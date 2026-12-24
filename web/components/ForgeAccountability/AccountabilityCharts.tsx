import { Bar, BarChart, CartesianGrid, ComposedChart, Line, ReferenceLine, ResponsiveContainer, Scatter, ScatterChart, Tooltip, XAxis, YAxis } from "recharts";
import type { CalibrationBin, DailyPoint, OverviewResponse, VarianceBin } from "lib/forge-accountability/accountabilityContract";
import { count, fixed, shortDate, signed } from "./accountabilityFormat";
import styles from "./ForgeAccountability.module.scss";

const FORGE = "var(--chart-forge)", INK = "var(--chart-ink)", GRID = "var(--chart-grid)", SURFACE = "var(--chart-surface)";
const TICK = { fill: INK, fontSize: 11 }, AXIS = { stroke: GRID, tickLine: false } as const;
const MARGIN = { top: 18, right: 12, bottom: 4, left: 0 };

function Tip({ active, payload, rows }: { active?: boolean; payload?: Array<{ payload: any }>; rows: (point: any) => Array<[string, string]> }) {
  const point = payload?.[0]?.payload;
  if (!active || !point) return null;
  const [[title], ...values] = rows(point);
  return <div className={styles.tooltip}><strong>{title}</strong>{values.map(([label, value]) => <span key={label}>{label}<b>{value}</b></span>)}</div>;
}
function TableView({ caption, head, rows }: { caption: string; head: string[]; rows: string[][] }) {
  return <details className={styles.tableView}><summary>Show as table</summary>
    <div className={styles.scroll} role="region" aria-label={caption} tabIndex={0}><table><caption>{caption}</caption>
      <thead><tr>{head.map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
      <tbody>{rows.map(([first, ...rest]) => <tr key={first}><th scope="row">{first}</th>{rest.map((value, index) => <td key={index}>{value}</td>)}</tr>)}</tbody></table></div></details>;
}
function Frame({ title, note, legend, children }: { title: string; note: string; legend?: React.ReactNode; children: React.ReactNode }) {
  return <section className={styles.panel} aria-label={title}><header className={styles.panelHeader}><h3>{title}</h3>{legend}</header><p className={styles.note}>{note}</p>{children}</section>;
}
const Empty = ({ children }: { children: React.ReactNode }) => <p className={styles.empty}>{children}</p>;
const TrendLegend = () => <ul className={styles.legend}><li><i className={styles.keyDot} />One day</li><li><i className={styles.keyLine} />7-day average</li></ul>;

function Trend({ daily, metric, name }: { daily: DailyPoint[]; metric: "mae" | "bias"; name: string }) {
  const rolling = metric === "mae" ? "rollingMae" : "rollingBias", show = metric === "mae" ? fixed : signed;
  return <div className={styles.plot} role="img" aria-label={`${name} by day. The same numbers are in the table below.`}><ResponsiveContainer width="100%" height={220}>
    <ComposedChart data={daily} margin={MARGIN}>
      <CartesianGrid stroke={GRID} vertical={false} />
      <XAxis dataKey="date" tickFormatter={shortDate} tick={TICK} {...AXIS} minTickGap={24} />
      <YAxis tick={TICK} {...AXIS} axisLine={false} width={40} tickFormatter={value => metric === "mae" ? String(value) : signed(value, 1)} domain={metric === "mae" ? [0, "auto"] : [(low: number) => Math.min(-1, Math.floor(low)), (high: number) => Math.max(1, Math.ceil(high))]} />
      {metric === "bias" && <ReferenceLine y={0} stroke={INK} strokeWidth={1} />}
      <Tooltip isAnimationActive={false} cursor={{ stroke: INK, strokeWidth: 1 }} content={<Tip rows={(point: DailyPoint) => [[shortDate(point.date), ""], ["That day", show(point[metric])], ["7-day average", point[rolling] === null ? show(null) : `${show(point[rolling])} (${point.rollingDays} days)`], ["Graded", count(point.n)]]} />} />
      <Line dataKey={metric} stroke="none" isAnimationActive={false} dot={{ r: 4, fill: FORGE, fillOpacity: 0.45, stroke: SURFACE, strokeWidth: 2 }} activeDot={{ r: 5, fill: FORGE, stroke: SURFACE, strokeWidth: 2 }} />
      <Line dataKey={rolling} stroke={FORGE} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" dot={false} activeDot={false} isAnimationActive={false} />
    </ComposedChart></ResponsiveContainer></div>;
}

const edge = (bin: VarianceBin) => bin.from === null ? `${signed(bin.to, 1)} or lower` : bin.to === null ? `${signed(bin.from, 1)} or higher` : `${signed(bin.from, 1)} to ${signed(bin.to, 1)}`;
const middle = (bin: VarianceBin, width: number) => bin.from === null ? bin.to! - width / 2 : bin.from + width / 2;

/** The two charts by day, and their table. */
function DailyFrames({ daily, graded }: { daily: DailyPoint[]; graded: number }) {
  const weekly = daily.some(point => point.rollingMae !== null);
  const weekNote = weekly ? " The 7-day line breaks on dates with nothing graded." : " The 7-day average needs a range of seven days, with at least two of them graded.";
  return <>
    <Frame title="Average miss by day" legend={<TrendLegend />} note={`Fantasy points per player-game. Lower is better.${weekNote}`}>
      {graded ? <Trend daily={daily} metric="mae" name="Average miss" />
        : <Empty>No graded games in this range.</Empty>}
    </Frame>
    <Frame title="Lean by day" legend={<TrendLegend />} note={`Above zero, FORGE projected too much. Below zero, too little.${weekNote}`}>
      {graded ? <Trend daily={daily} metric="bias" name="Lean" /> : <Empty>No graded games in this range.</Empty>}
    </Frame>
    {graded > 0 && <div className={styles.wide}><TableView caption="Average miss and lean by day" head={["Date", "Graded", "Average miss", "7-day miss", "Lean", "7-day lean", "Days in average"]}
      rows={daily.map(point => [shortDate(point.date), count(point.n), fixed(point.mae), fixed(point.rollingMae), signed(point.bias), signed(point.rollingBias), point.rollingDays ? count(point.rollingDays) : "–"])} /></div>}
  </>;
}
/** A season has only the charts by day. */
export const DailyCharts = (props: { daily: DailyPoint[]; graded: number }) => <div className={styles.charts}><DailyFrames {...props} /></div>;

export default function AccountabilityCharts({ data }: { data: OverviewResponse }) {
  const { daily, calibration, variance, summary } = data, unit = data.playerClass === "skater" ? 1 : 2;
  const reach = Math.ceil(Math.max(1, ...calibration.flatMap(bin => [bin.projected, bin.actual]))), low = Math.floor(Math.min(0, ...calibration.flatMap(bin => [bin.projected, bin.actual])));
  const bins = variance.map(bin => ({ ...bin, label: middle(bin, unit) }));
  return <div className={styles.charts}>
    <DailyFrames daily={daily} graded={summary.n} />
    <Frame title="Projected vs. actual" note="Player-games sorted by projection and split into ten equal groups. On the dashed line, projections matched results.">
      {calibration.length ? <><div className={styles.plot} role="img" aria-label="Average projected and actual points for ten groups. The same numbers are in the table below."><ResponsiveContainer width="100%" height={260}>
        <ScatterChart margin={{ ...MARGIN, bottom: 18 }}>
          <CartesianGrid stroke={GRID} />
          <XAxis type="number" dataKey="projected" domain={[low, reach]} tick={TICK} {...AXIS} label={{ value: "Projected", position: "insideBottom", offset: -8, fill: INK, fontSize: 11 }} />
          <YAxis type="number" dataKey="actual" domain={[low, reach]} tick={TICK} {...AXIS} width={40} label={{ value: "Actual", angle: -90, position: "insideLeft", offset: 12, fill: INK, fontSize: 11 }} />
          <ReferenceLine segment={[{ x: low, y: low }, { x: reach, y: reach }]} stroke={INK} strokeWidth={1.5} strokeDasharray="6 4" />
          <Tooltip isAnimationActive={false} cursor={false} content={<Tip rows={(bin: CalibrationBin) => [[`Group ${bin.bin} of 10`, ""], ["Projected", fixed(bin.projected)], ["Actual", fixed(bin.actual)], ["Graded", count(bin.n)]]} />} />
          <Scatter data={calibration} isAnimationActive={false} shape={(props: any) => <g><circle cx={props.cx} cy={props.cy} r={14} fill="transparent" /><circle cx={props.cx} cy={props.cy} r={5} fill={FORGE} stroke={SURFACE} strokeWidth={2} /></g>} />
        </ScatterChart></ResponsiveContainer></div>
        <TableView caption="Projected and actual points by projection group" head={["Group", "Graded", "Range", "Projected", "Actual"]}
          rows={calibration.map(bin => [String(bin.bin), count(bin.n), `${fixed(bin.minProjected, 1)} to ${fixed(bin.maxProjected, 1)}`, fixed(bin.projected), fixed(bin.actual)])} /></>
        : <Empty>This chart needs at least 100 graded player-games. This range has {count(summary.n)}.</Empty>}
    </Frame>
    <Frame title="How far off, and which way" note="Projected minus actual. Left of zero, the player beat the projection.">
      {bins.length ? <><div className={styles.plot} role="img" aria-label="Number of player-games by size of miss. The same numbers are in the table below."><ResponsiveContainer width="100%" height={260}>
        <BarChart data={bins} margin={{ ...MARGIN, bottom: 18 }} barCategoryGap={1}>
          <CartesianGrid stroke={GRID} vertical={false} />
          <XAxis dataKey="label" tick={TICK} {...AXIS} interval={1} tickFormatter={value => signed(value, 0)} label={{ value: "Points off", position: "insideBottom", offset: -8, fill: INK, fontSize: 11 }} />
          <YAxis tick={TICK} {...AXIS} axisLine={false} width={40} allowDecimals={false} tickFormatter={count} />
          <Tooltip isAnimationActive={false} cursor={{ fill: GRID }} content={<Tip rows={(bin: VarianceBin) => [[`${edge(bin)} points`, ""], ["Player-games", count(bin.n)]]} />} />
          <Bar dataKey="n" fill={FORGE} maxBarSize={24} radius={[4, 4, 0, 0]} isAnimationActive={false} />
        </BarChart></ResponsiveContainer></div>
        <TableView caption="Player-games by size of miss" head={["Points off", "Player-games"]} rows={variance.map(bin => [edge(bin), count(bin.n)])} /></>
        : <Empty>No graded games in this range.</Empty>}
    </Frame>
  </div>;
}
