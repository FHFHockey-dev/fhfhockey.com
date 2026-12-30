// Made-up team totals in the shape of /api/v1/forge/team-categories. Nothing here is real.
const KEYS = ['G', 'A', 'SOG', 'PPP', 'HIT', 'BLK', 'PIM'];
const VALUES = { G: 2.9, A: 0, SOG: 28.8, PPP: 1.8, HIT: 21.6, BLK: 14.4, PIM: 9 };
const total = (value, status = 'total', counted = 18, expected = 18) =>
  ({ value, status, counted, expected, missing: expected - counted, duplicates: 0 });
const row = (gameId, startsAt, categories, edition, ruledOut = []) => ({ gameId, date: startsAt.slice(0, 10), startsAt,
  teamId: 1, team: 'F1', opponent: 'F2', edition, ruledOut, categories });
const edition = { date: '2026-10-08', issuedAt: '2026-10-07T14:00:00.000Z', state: 'current' };
const full = Object.fromEntries(KEYS.map((key) => [key, total(VALUES[key])]));
const none = Object.fromEntries(KEYS.map((key) => [key, total(null, 'no_forecast', 0, 0)]));
const tonight = row(103, '2026-10-08T23:00:00Z', full, edition);
const later = row(106, '2026-10-11T23:00:00Z', none, null);
const reply = (games, extra = {}) => ({ status: 'ok', generatedAt: '2026-10-07T16:00:00.000Z', games, ...extra });

export const TEAM_TOTALS = {
  ready: reply([tonight, later]),
  partial: reply([row(103, tonight.startsAt, { ...full, G: total(2.6, 'partial', 17, 19), A: total(null, 'unavailable', 19, 19),
    SOG: total(null, 'no_forecast', 0, 18) }, { ...edition, state: 'held' },
  [{ name: 'Alexandre Gauthier-Desjardins', when: 'at_forecast' }, { name: 'Ukko-Pekka Example', when: 'at_forecast' }]), later]),
  unavailable: reply([], { status: 'unavailable' }),
};

// A synthetic four-game selection and the other complete team totals in the same response.
const games = [
  [102, '2026-10-07T23:00:00Z', 'DAL', [3.6, 5.9, 33.1, 1.1, 18.4, 14.4, 9]],
  [104, '2026-10-10T01:00:00Z', 'UTA', [2.4, 4.1, 27.1, 0.7, 24.9, 16.8, 8.1]],
  [105, '2026-10-11T02:00:00Z', 'VGK', [2.9, 4.6, 28, 1.5, 20.2, 13.8, 8.4]],
  [106, '2026-10-12T00:00:00Z', 'SEA', null],
];
export const COMPACT_TOTALS = reply([
  ...games.map(([id, start, opponent, values], index) => {
    const date = '2026-10-' + String(id - 95).padStart(2, '0');
    const categories = values ? Object.fromEntries(KEYS.map((key, n) =>
      [key, index === 2 ? total(values[n], 'partial', 17, 18) : total(values[n])])) : none;
    return { ...row(id, start, categories, values ? { ...edition, date } : null), team: 'COL', date, opponent };
  }),
  ...Array.from({ length: 14 }, (_, n) => {
    const values = [2.1 + n * .11, 3 + n * .2, 24 + n * .65, .8 + n * .08, 18 + n * .45, 12 + n * .51, 6 + n * .4];
    return { ...row(700 + n, tonight.startsAt, Object.fromEntries(KEYS.map((key, i) =>
      [key, total(Number(values[i].toFixed(1)))])), edition), teamId: n + 6, team: 'F' + (n + 6) };
  }),
]);
