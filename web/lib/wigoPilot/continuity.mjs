import { isDeepStrictEqual as same } from 'node:util';
import { hour, micros, positiveId, readCapture } from './cutoff.mjs';

const finalStates = ['FINAL', 'OFF'];
const finalityEndpoints = ['boxscore', 'play-by-play', 'landing'];
const day = 24 * hour;
const captureLimit = 7;
const enrolledDays = 3;

function checkSchedule(slots) {
  const clocks = slots.map((slot) => {
    // W-4 delta c: any whole-minute UTC slot; several slots must still be exactly one day apart.
    if (typeof slot !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\.000Z$/.test(slot)) {
      throw new Error('Scheduled slots must use whole-minute UTC timestamps');
    }
    return micros(slot);
  });
  if (clocks.some((clock, index) => index > 0 && clock !== clocks[index - 1] + day)) {
    throw new Error('Scheduled slots must be consecutive');
  }
  return clocks;
}

function rawReceipt(raw) {
  return {
    game: raw.game_id, endpoint: raw.endpoint, hash: raw.payload_hash, state: raw.state,
    fetched: micros(raw.fetched_at), created: micros(raw.created_at),
  };
}

function checkRaw(raw, receipts, identities) {
  const receipt = rawReceipt(raw);
  const { game, endpoint, hash } = receipt;
  const identity = `${game}:${endpoint}:${hash}`;
  const previous = receipts.get(raw.id);
  if ((previous && !same(previous, receipt)) || (identities.has(identity) && identities.get(identity) !== raw.id)) {
    throw new Error('Retained raw ID has conflicting metadata or identity');
  }
  receipts.set(raw.id, receipt);
  identities.set(identity, raw.id);
  return receipt;
}

function checkCost(cost) {
  if (cost?.selectsAttempted !== 1 || cost.providerRequests !== 0 ||
      !positiveId(cost.returnedBytes) || cost.returnedBytes > 1_048_576 ||
      !Number.isFinite(cost.latencyMs) || cost.latencyMs < 0 || cost.latencyMs > 8000) {
    throw new Error('SELECT cost, byte or deadline guard failed');
  }
}

// Successful SELECTs are a contiguous prefix. Once enrollment closes and pending is empty,
// later scheduled days consume no query and therefore have no entry in this history.
export function validateHistory(reads, schedule) {
  if (!Array.isArray(reads) || reads.length > captureLimit ||
      reads.some((read, index) => read?.dayNumber !== index + 1)) {
    throw new Error('Successful SELECT reads must form a contiguous prefix from Day 1');
  }
  if (schedule !== undefined && (!Array.isArray(schedule) || schedule.length < 1 || schedule.length > captureLimit)) {
    throw new Error('A predeclared schedule must have one to seven slots');
  }
  const clocks = checkSchedule(schedule ?? reads.map(({ scheduledAt }) => scheduledAt));
  const cohort = new Map();
  const pending = new Set();
  const captures = [];
  const rawReceipts = new Map();
  const rawIdentities = new Map();
  const rawProjections = new Map();
  const heads = new Map();
  const tuples = new Map();
  let previousThrough;

  for (const { dayNumber, scheduledAt, payload, cost } of reads) {
    const scheduled = clocks[dayNumber - 1];
    if (schedule && schedule[dayNumber - 1] !== scheduledAt) throw new Error('Read diverged from its predeclared slot');
    if (dayNumber > enrolledDays && !pending.size) throw new Error('SELECT used after enrollment closed and pending cleared');
    checkCost(cost);
    const capture = readCapture(payload, `DAY-${dayNumber}-READ.json`);
    const from = micros(capture.statementStartedAt);
    const through = micros(capture.observedAt);
    if (from < scheduled || from - scheduled > 60_000_000 ||
        (previousThrough !== undefined && from <= previousThrough)) {
      throw new Error('Actual statement clock is outside its scheduled slot or read order');
    }
    if (captures.length && captures[0].lineage !== capture.lineage) throw new Error('Snapshot lineage changed');
    previousThrough = through;

    if (!Array.isArray(payload.enrollment) || payload.enrollment.length > (dayNumber <= enrolledDays ? 2 : 0)) {
      throw new Error('Enrollment exceeded its daily game cap or closed window');
    }
    let previousEnrollment;
    for (const raw of payload.enrollment) {
      if (!raw || !capture.gameIds.includes(raw.game_id) || cohort.has(raw.game_id) || !positiveId(raw.id) ||
          !finalityEndpoints.includes(raw.endpoint) || !finalStates.includes(raw.state) || raw.identity_conflict !== false ||
          typeof raw.payload_hash !== 'string' || !/^[a-f0-9]{64}$/.test(raw.payload_hash)) {
        throw new Error('Finality receipt identity conflict or repeated enrollment');
      }
      const { fetched, created } = checkRaw(raw, rawReceipts, rawIdentities);
      if (fetched <= scheduled - day || fetched > scheduled || created > scheduled) {
        throw new Error('Finality receipt fell outside the eligible slot window');
      }
      if (previousEnrollment && (fetched < previousEnrollment.fetched ||
          (fetched === previousEnrollment.fetched && raw.game_id <= previousEnrollment.game))) {
        throw new Error('Enrollment order diverged from finality then game ID');
      }
      previousEnrollment = { fetched, game: raw.game_id };
      cohort.set(raw.game_id, { raw, fetched, scheduled });
      pending.add(raw.game_id);
    }
    if (cohort.size > 6 || capture.gameIds.length !== pending.size || capture.gameIds.some((id) => !pending.has(id))) {
      throw new Error('Read game set differs from enrollment and pending custody');
    }

    for (const raw of payload.sources) {
      const { fetched, created } = checkRaw(raw, rawReceipts, rawIdentities);
      const projection = { complete: raw.complete, items: raw.items };
      if (rawProjections.has(raw.id) && !same(rawProjections.get(raw.id), projection)) {
        throw new Error('Retained raw ID has conflicting projection contents');
      }
      rawProjections.set(raw.id, projection);
      const enrollment = cohort.get(raw.game_id);
      if (finalStates.includes(raw.state) && created <= enrollment.scheduled &&
          (fetched < enrollment.fetched || (fetched === enrollment.fetched && raw.id < enrollment.raw.id))) {
        throw new Error('Retained final source predates the claimed first finality receipt');
      }

      const key = `${raw.game_id}:${raw.endpoint}`;
      const generation = BigInt(raw.head_generation);
      const previous = heads.get(key);
      if (previous && generation < previous.generation) throw new Error('Source head generation regressed');
      if (previous && generation === previous.generation && raw.id !== previous.id) {
        throw new Error('Source head generation contradicts retained raw identity');
      }
      heads.set(key, { generation, id: raw.id });
    }

    for (const row of payload.rows) {
      const tuple = `${row.relation}:${row.tuple}:${row.version}`;
      if (tuples.has(tuple) && !same(tuples.get(tuple), row)) {
        throw new Error('Same stored tuple version has conflicting contents or exact key');
      }
      tuples.set(tuple, row);
    }
    captures.push(capture);

    // A failed or missing bracket remains an evidence gap after its scheduled right-side opportunity.
    for (const id of pending) {
      if (from > cohort.get(id).fetched + 72 * hour) pending.delete(id);
    }
  }
  return {
    captures,
    cohort: [...cohort.values()].map(({ raw }) => raw),
    pending: [...pending].sort((a, b) => a - b),
  };
}
