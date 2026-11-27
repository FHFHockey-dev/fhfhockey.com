import { checkServerIdentity } from "node:tls";
import { Pool, type PoolClient } from "pg";

const writers = {
  ingest: ["GOALIE_INGEST_DATABASE_URL", "fhfh_epoch_ingest"],
  automatic: ["GOALIE_AUTOMATIC_DATABASE_URL", "fhfh_epoch_automatic"],
  editor: ["GOALIE_EDITOR_DATABASE_URL", "fhfh_epoch_editor"],
} as const;

export class GoalieWriterUnavailableError extends Error {}

export type GoalieWriterRole = keyof typeof writers;
const pools = new Map<GoalieWriterRole, Pool>();

function writerPool(role: GoalieWriterRole): Pool {
  const existing = pools.get(role);
  if (existing) return existing;
  const [setting, login] = writers[role];
  const value = process.env[setting];
  if (!value) throw new GoalieWriterUnavailableError(`Missing server-side ${setting}.`);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new GoalieWriterUnavailableError(`Invalid server-side ${setting}.`);
  }
  const local = process.env.NODE_ENV === "test" && !process.env.VERCEL
    && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  const socket = local ? url.searchParams.get("host") : null;
  const user = decodeURIComponent(url.username);
  const database = decodeURIComponent(url.pathname.slice(1));
  if (!["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname || !database
      || (user !== login && !user.startsWith(login + ".")) || (!local && !url.password)
      || (socket !== null && !socket.startsWith("/"))
      || Array.from(url.searchParams).some(([key, val]) =>
        !(local && key === "host") && !(key === "sslmode" && val === "verify-full"))) {
    throw new GoalieWriterUnavailableError(`Invalid native writer configuration for ${role}.`);
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const pool = new Pool({
    host: socket ?? hostname,
    port: Number(url.port || 5432),
    database,
    user,
    password: decodeURIComponent(url.password),
    ssl: local ? false : {
      rejectUnauthorized: true,
      checkServerIdentity: (_name, certificate) => checkServerIdentity(hostname, certificate),
    },
    max: 1,
    connectionTimeoutMillis: 4000,
    idleTimeoutMillis: 5000,
    allowExitOnIdle: true,
    application_name: `fhfh-goalie-${role}`,
  });
  pool.on("error", () => console.error(`Idle goalie ${role} connection failed.`));
  pools.set(role, pool);
  return pool;
}

/** Authenticate the actual database session inside the transaction used by the mutation. */
export async function withGoalieWriter<T>(
  role: GoalieWriterRole,
  operation: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await writerPool(role).connect();
  let discard = false;
  try {
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    const result = await client.query<{ admitted: boolean }>(
      `select session_user = $1 and current_user = $1 as admitted,
              set_config('idle_in_transaction_session_timeout', '15s', true),
              set_config('statement_timeout', '15s', true),
              set_config('lock_timeout', '2s', true)`,
      [writers[role][1]],
    );
    if (result.rows[0]?.admitted !== true) throw new GoalieWriterUnavailableError(`Database did not authenticate the ${role} writer.`);
    const value = await operation(client);
    await client.query("COMMIT");
    return value;
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch { discard = true; }
    throw error;
  } finally {
    client.release(discard);
  }
}
