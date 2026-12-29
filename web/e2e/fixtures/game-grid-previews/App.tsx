import React, { Profiler, useState } from 'react';
import { createRoot } from 'react-dom/client';
import GameGrid, { GameGridMode } from 'components/GameGrid/GameGrid';
import TeamDetails from 'components/GameGrid/TeamDetails';
import GameGridContext from 'components/GameGrid/contexts/GameGridContext';
import DateRangeTeamGrid from 'components/GameGrid/DateRangeTeamGrid';
import type { TeamForecasts } from 'components/GameGrid/utils/useTeamForecasts';
import { TEAM_TOTALS } from './team-totals.mjs';
import { goalieWorkloadFixture, readGoalieFixture, setFixtureState } from './data';
import { readGoalieGrid, readGoalieWorkload } from 'components/GameGrid/utils/readGoalieSources';
const profile: unknown[] = [];
(window as any).__gridProfile = profile;

const starts = ['2026-10-08T23:00:00Z', '2026-10-11T23:00:00Z'];
const totals = (state: 'ready' | 'partial') => ({ status: 'ready', games: TEAM_TOTALS[state].games, readAt: TEAM_TOTALS[state].generatedAt }) as TeamForecasts;
const forecastStates: Record<string, TeamForecasts> = { ready: totals('ready'), partial: totals('partial'),
  unavailable: { status: 'unavailable', games: [], readAt: null }, loading: { status: 'loading', games: [], readAt: null } };
const schedule = { THU: { id: 103, season: 20262027, gameType: 2, gameDate: '2026-10-08', gameState: 'FUT', startTimeUTC: starts[0], homeTeam: { id: 1 }, awayTeam: { id: 2 } },
  SUN: { id: 106, season: 20262027, gameType: 2, gameDate: '2026-10-11', gameState: 'PRE', startTimeUTC: starts[1], homeTeam: { id: 1 }, awayTeam: { id: 2 } } };
const dates = ['2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08', '2026-10-09', '2026-10-10', '2026-10-11'];
function App() {
  const goalieHttp = new URLSearchParams(location.search).has('goalie-http');
  const dateRange = new URLSearchParams(location.search).has('date-range');
  const [dateRangeGoalies, setDateRangeGoalies] = useState(new URLSearchParams(location.search).get('view') === 'goalies');
  const [mode, setMode] = useState<GameGridMode>('7-Day-Forecast');
  const [previewState, setPreviewState] = useState('ready');
  const [mountKey, setMountKey] = useState(0);
  const details = new URLSearchParams(location.search).has('details');
  const stickyHeader = new URLSearchParams(location.search).has('sticky-header');
  return <>
    {stickyHeader && <header data-site-header style={{ position: 'sticky', top: 0, zIndex: 1000, height: 'var(--fixture-header-height, 68px)', background: '#141719' }}>Site navbar fixture</header>}
    <main>
    <button onClick={() => setMountKey(k => k + 1)}>Remount grid fixture</button>
    <p>Isolated synthetic fixtures. The real public-reader consumer uses isolated local HTTP fixtures. No production data is connected.</p>
    {dateRange ? <DateRangeTeamGrid start="2026-10-05" end="2026-10-25" goalieView={dateRangeGoalies}
      onGoalieViewChange={setDateRangeGoalies} goalieReader={goalieHttp ? readGoalieGrid : readGoalieFixture} /> : details ? <>
      <h1>Game Grid preview fixture</h1><h2>Upcoming team forecasts</h2>
      <label>Preview fixture <select value={previewState} onChange={(event) => setPreviewState(event.target.value)}>
        {['ready', 'partial', 'unavailable', 'loading', 'bye', 'unknown', 'started'].map((state) => <option key={state}>{state}</option>)}
      </select></label>
      <GameGridContext><TeamDetails teamId={1} startDate={dates[0]} asOf="2026-10-07T16:00:00Z"
        schedule={['bye', 'unknown'].includes(previewState) ? {} : previewState === 'started' ? { ...schedule, THU: { ...schedule.THU, gameState: 'LIVE' } } : schedule}
        scheduleCoverage={previewState === 'unknown' ? undefined : { known: 7, expected: 7 }} coveredDates={dates}
        forecasts={forecastStates[previewState] ?? forecastStates.ready} onRetryForecasts={() => setPreviewState('ready')} />
      </GameGridContext>
    </> : <>
      <button onClick={() => setFixtureState('refreshed')}>Refresh schedule fixture</button>
      <button onClick={() => setFixtureState('partial')}>Partial schedule fixture</button>
      <button onClick={() => setFixtureState('empty')}>Empty schedule fixture</button>
      <button onClick={() => setFixtureState('postponed')}>Postponed schedule fixture</button>
      <button onClick={() => setFixtureState('stale')}>Stale schedule fixture</button>
      <button onClick={() => setFixtureState('ready')}>Ready schedule fixture</button>
      {new URLSearchParams(location.search).get('view') === 'goalies' && <button onClick={() => setFixtureState('goalie-change')}>Change goalie fixture</button>}
      <Profiler id="GameGrid" onRender={(_, phase, duration, baseDuration, start, commit) => profile.push({ phase, duration, baseDuration, start, commit })}><GameGrid key={mountKey} mode={mode} setMode={setMode}
        goalieReader={goalieHttp ? readGoalieGrid : readGoalieFixture}
        goalieWorkloadReader={goalieHttp ? readGoalieWorkload : undefined}
        goalieWorkload={!goalieHttp ? goalieWorkloadFixture : undefined} /></Profiler>
    </>}
  </main></>;
}
// Match the app's global box model without requesting its external font imports.
const reset = document.createElement('style');
reset.textContent = '* { box-sizing: border-box; }';
document.head.append(reset);
document.body.style.cssText = 'margin:0;background:#101115;color:#fff;font-family:Arial,sans-serif';
createRoot(document.getElementById('root')!).render(<App />);
