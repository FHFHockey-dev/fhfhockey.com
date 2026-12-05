import { isDeepStrictEqual as same } from 'node:util';

export const hour = 3_600_000_000;
const sourceFor = {
  wgo: 'nhl-stats:skater-summary',
  box: 'gamecenter:boxscore',
  legacy_event: 'gamecenter:play-by-play',
  normalized_event: 'gamecenter:play-by-play',
};
const gameStats = ['goals', 'assists', 'points', 'shots'];
const creditRoles = ['scorer', 'primaryAssist', 'secondaryAssist'];
const rawEndpoints = ['boxscore', 'play-by-play'];
const hash64 = /^[a-f0-9]{64}$/;
const positiveDecimal = /^[1-9]\d*$/;

export const positiveId = (value) => Number.isSafeInteger(value) && value > 0;
const regularSeasonId = (value) => positiveId(value) && Math.floor(value / 10000) % 100 === 2;
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value) => typeof value === 'string' && value.trim().length > 0;

export function micros(value) {
  const parts = typeof value === 'string' &&
    /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(?:\+00:00|Z)$/.exec(value);
  if (!parts) throw new Error('Invalid UTC capture timestamp');
  const millis = Date.parse(value);
  const precise = millis * 1000 + Number((parts[2] ?? '').padEnd(6, '0').slice(3));
  if (!Number.isSafeInteger(precise) || new Date(millis).toISOString().slice(0, 19) !== parts[1]) {
    throw new Error('Invalid UTC capture timestamp');
  }
  return precise;
}

function iso(value) {
  const millis = Math.floor(value / 1000);
  const fraction = String(value - millis * 1000).padStart(3, '0');
  return new Date(millis).toISOString().replace('Z', `${fraction}Z`);
}

function captureClocks(capture) {
  const from = micros(capture.statementStartedAt);
  const through = micros(capture.observedAt);
  if (!text(capture.receipt) || !text(capture.lineage) || through < from || through - from > 8_000_000) {
    throw new Error('Capture receipt, lineage or read clocks are invalid');
  }
  return { from, through };
}

function snapshotFor(capture, key, family) {
  return {
    ...captureClocks(capture), receipt: capture.receipt, statementStartedAt: capture.statementStartedAt,
    observedAt: capture.observedAt, lineage: capture.lineage,
    pin: capture.pins.find((entry) => entry.gameId === key.gameId && entry.family === family),
    row: capture.rows.find((entry) => entry.key === key.name),
  };
}

function exactPin(pin) {
  return pin && typeof pin.generation === 'string' && positiveDecimal.test(pin.generation) &&
    typeof pin.hash === 'string' && hash64.test(pin.hash) && pin.rawId && pin.complete === true &&
    ['FINAL', 'OFF'].includes(pin.state) && Array.isArray(pin.items);
}

function exactRow(row) {
  return row && typeof row.relation === 'string' && positiveDecimal.test(row.relation) &&
    typeof row.tuple === 'string' && /^\((?:0|[1-9]\d*),[1-9]\d*\)$/.test(row.tuple) &&
    typeof row.xmin === 'string' && positiveDecimal.test(row.xmin) &&
    typeof row.hash === 'string' && /^[a-f0-9]{32}$/.test(row.hash);
}

export function readCapture(payload, receipt) {
  if (!object(payload)) throw new Error('Missing bounded SELECT payload');
  if (Object.hasOwn(payload, 'stop')) throw new Error(payload.stop || 'SELECT stop receipt');
  const { gameIds, counts, sources, rows, lineage, statementStartedAt, observedAt } = payload;
  if (!Array.isArray(gameIds) || !Array.isArray(sources) || !Array.isArray(rows) || !object(counts) ||
      gameIds.length > 6 || gameIds.some((id) => !regularSeasonId(id)) ||
      gameIds.length !== new Set(gameIds).size || counts.games !== gameIds.length ||
      counts.pins !== sources.length || sources.length > 36 ||
      counts.stored_rows !== rows.length || rows.length > 720 ||
      sources.some((pin) => !object(pin) || !Array.isArray(pin.items)) ||
      counts.source_lines !== sources.reduce((n, pin) => n + pin.items.length, 0) || counts.source_lines > 1200 ||
      !Array.isArray(lineage) || lineage.length !== 2 || !text(lineage[0])) {
    throw new Error('Bounded SELECT receipt failed shape or count checks');
  }
  const boot = micros(lineage[1]);
  const capture = { receipt, lineage: JSON.stringify([lineage[0], iso(boot)]), gameIds, statementStartedAt, observedAt };
  const { from, through } = captureClocks(capture);
  if (boot > from) throw new Error('Primary lineage is newer than the read');

  const pinKeys = new Set();
  const rawIds = new Set();
  for (const pin of sources) {
    const key = `${pin.game_id}:${pin.endpoint}`;
    if (!gameIds.includes(pin.game_id) || !rawEndpoints.includes(pin.endpoint) || pinKeys.has(key) ||
        !positiveId(pin.id) || rawIds.has(pin.id) || pin.identity_conflict !== false ||
        typeof pin.head_generation !== 'string' || !positiveDecimal.test(pin.head_generation) ||
        typeof pin.payload_hash !== 'string' || !hash64.test(pin.payload_hash) ||
        (pin.complete !== null && typeof pin.complete !== 'boolean') ||
        (pin.state !== null && typeof pin.state !== 'string')) {
      throw new Error('Source head or raw identity integrity conflict');
    }
    if (micros(pin.fetched_at) > through || micros(pin.created_at) > through) {
      throw new Error('Source head is newer than its read');
    }
    if (pin.items.length > (pin.endpoint === 'boxscore' ? 40 : 20)) {
      throw new Error('Per-game source projection cap exceeded');
    }
    if (pin.items.some((line) => !object(line) || !positiveId(line.id)) ||
        pin.items.length !== new Set(pin.items.map(({ id }) => id)).size) {
      throw new Error('Source exact-key integrity conflict');
    }
    pinKeys.add(key);
    rawIds.add(pin.id);
  }

  const feedCounts = new Map();
  const rowKeys = new Set();
  const tupleKeys = new Set();
  for (const row of rows) {
    if (!object(row) || !gameIds.includes(row.game_id) || !positiveId(row.id) ||
        !Object.hasOwn(sourceFor, row.feed) || !exactRow({ ...row, xmin: row.version }) || !object(row.fields) ||
        (row.feed === 'normalized_event'
          ? !(row.writer_source_hash === null || (typeof row.writer_source_hash === 'string' && hash64.test(row.writer_source_hash)))
          : row.writer_source_hash !== null)) {
      throw new Error('Stored exact key or tuple integrity failure');
    }
    const feedKey = `${row.feed}:${row.game_id}`;
    const key = `${feedKey}:${row.id}`;
    const tupleKey = `${row.relation}:${row.tuple}:${row.version}`;
    if (rowKeys.has(key) || tupleKeys.has(tupleKey)) throw new Error('Duplicate stored exact key or tuple version');
    const count = (feedCounts.get(feedKey) ?? 0) + 1;
    if (count > (row.feed.endsWith('_event') ? 20 : 40)) throw new Error('Per-game stored projection cap exceeded');
    feedCounts.set(feedKey, count);
    rowKeys.add(key);
    tupleKeys.add(tupleKey);
  }
  const pins = sources.map((pin) => ({
    gameId: pin.game_id, family: `gamecenter:${pin.endpoint}`, generation: pin.head_generation,
    rawId: pin.id, hash: pin.payload_hash, state: pin.state, complete: pin.complete, items: pin.items,
    fetchedAt: pin.fetched_at, storedAt: pin.created_at,
  }));
  const exactRows = rows.flatMap((row) => (row.feed.endsWith('_event') ? ['credit'] : gameStats).map((stat) => ({
    key: `${row.feed}:${row.game_id}:${row.id}:${stat}`, relation: row.relation, tuple: row.tuple, xmin: row.version,
    hash: row.hash, fields: row.fields, writerSourceHash: row.writer_source_hash,
  })));
  return { ...capture, pins, rows: exactRows };
}

export function explicitValue(value, stat) {
  if (stat !== 'credit') return Number.isSafeInteger(value) && value >= 0;
  if (!object(value) || !positiveId(value.scorer) ||
      creditRoles.some((role) => !Object.hasOwn(value, role) || (value[role] !== null && !positiveId(value[role])))) {
    return false;
  }
  const credited = creditRoles.map((role) => value[role]).filter((id) => id !== null);
  return (value.secondaryAssist === null || value.primaryAssist !== null) && new Set(credited).size === credited.length;
}

// Exact evidence requires two reads that surround the cutoff, with the same durable versions.
export function atCutoff({ key, finality, horizon, captures }) {
  if (key.gameId !== finality.gameId || !['OFF', 'FINAL'].includes(finality.state) ||
      !text(finality.receipt) || ![24, 72].includes(horizon) || !Object.hasOwn(sourceFor, key.feed) ||
      !positiveId(key.id) || !(key.feed.endsWith('_event') ? key.stat === 'credit' : gameStats.includes(key.stat)) ||
      key.name !== `${key.feed}:${key.gameId}:${key.id}:${key.stat}`) {
    throw new Error('Invalid finality, horizon or feed');
  }
  const cutoff = micros(finality.observedAt) + horizon * hour;
  const family = sourceFor[key.feed];
  const evidence = captures.filter(({ gameIds }) => gameIds.includes(key.gameId))
    .map((capture) => snapshotFor(capture, key, family));
  const left = evidence.filter(({ through }) => through <= cutoff && cutoff - through <= 24 * hour)
    .sort((a, b) => b.through - a.through)[0];
  const right = evidence.filter(({ from }) => from > cutoff && from - cutoff <= 24 * hour)
    .sort((a, b) => a.from - b.from)[0];
  const base = { key: key.name, finality: finality.receipt, horizon, cutoff: iso(cutoff), family, left, right };
  const insufficient = (reason) => ({ ...base, status: 'insufficient_evidence', reason });
  if (!left || !right) return insufficient('missing_cutoff_bracket');
  if (left.receipt === right.receipt || left.lineage !== right.lineage) throw new Error('Snapshot lineage changed');
  if (!exactPin(left.pin) || !exactPin(right.pin)) return insufficient('missing_complete_authority_head');
  const leftGeneration = BigInt(left.pin.generation);
  const rightGeneration = BigInt(right.pin.generation);
  if (leftGeneration > rightGeneration) throw new Error('Source head generation regressed');
  if (leftGeneration < rightGeneration) return insufficient('source_head_changed_across_cutoff');
  if (!same(left.pin, right.pin)) throw new Error('Source head generation contradicts retained payload');

  if (!exactRow(left.row) || !exactRow(right.row)) return insufficient('missing_present_row_version');
  const rowVersion = ({ relation, tuple, xmin }) => [relation, tuple, xmin];
  if (!same(rowVersion(left.row), rowVersion(right.row))) return insufficient('row_version_changed_across_cutoff');
  if (!same(left.row, right.row)) throw new Error('Same stored tuple version has conflicting contents');
  const line = left.pin.items.find(({ id }) => id === key.id);
  const value = line?.[key.stat];
  const stored = left.row.fields?.[key.stat];
  if (!explicitValue(value, key.stat) || !explicitValue(stored, key.stat)) {
    return insufficient('no_explicit_value_for_key');
  }
  return { ...base, status: 'comparable', sourceValue: value, storedValue: stored, matches: same(value, stored) };
}
