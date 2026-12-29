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
