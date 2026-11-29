import * as tls from "node:tls";
import { Pool, type PoolClient } from "pg";

const productionPooler = "aws-0-us-east-1.pooler.supabase.com";
const productionProject = "fyhftlxokyjtpndbkfse";
// Supabase Root 2021 CA, SHA-256 807025AD50D4ED219D2C9C7D299C004F824EB00CF7F65AFEF607D07B72E6CAFA.
// Inline the public root so the serverless writer needs no separate file or process-wide CA override.
const supabaseRoot2021 = `-----BEGIN CERTIFICATE-----
MIIDxDCCAqygAwIBAgIUbLxMod62P2ktCiAkxnKJwtE9VPYwDQYJKoZIhvcNAQEL
BQAwazELMAkGA1UEBhMCVVMxEDAOBgNVBAgMB0RlbHdhcmUxEzARBgNVBAcMCk5l
dyBDYXN0bGUxFTATBgNVBAoMDFN1cGFiYXNlIEluYzEeMBwGA1UEAwwVU3VwYWJh
c2UgUm9vdCAyMDIxIENBMB4XDTIxMDQyODEwNTY1M1oXDTMxMDQyNjEwNTY1M1ow
azELMAkGA1UEBhMCVVMxEDAOBgNVBAgMB0RlbHdhcmUxEzARBgNVBAcMCk5ldyBD
YXN0bGUxFTATBgNVBAoMDFN1cGFiYXNlIEluYzEeMBwGA1UEAwwVU3VwYWJhc2Ug
Um9vdCAyMDIxIENBMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAqQXW
QyHOB+qR2GJobCq/CBmQ40G0oDmCC3mzVnn8sv4XNeWtE5XcEL0uVih7Jo4Dkx1Q
DmGHBH1zDfgs2qXiLb6xpw/CKQPypZW1JssOTMIfQppNQ87K75Ya0p25Y3ePS2t2
GtvHxNjUV6kjOZjEn2yWEcBdpOVCUYBVFBNMB4YBHkNRDa/+S4uywAoaTWnCJLUi
cvTlHmMw6xSQQn1UfRQHk50DMCEJ7Cy1RxrZJrkXXRP3LqQL2ijJ6F4yMfh+Gyb4
O4XajoVj/+R4GwywKYrrS8PrSNtwxr5StlQO8zIQUSMiq26wM8mgELFlS/32Uclt
NaQ1xBRizkzpZct9DwIDAQABo2AwXjALBgNVHQ8EBAMCAQYwHQYDVR0OBBYEFKjX
uXY32CztkhImng4yJNUtaUYsMB8GA1UdIwQYMBaAFKjXuXY32CztkhImng4yJNUt
aUYsMA8GA1UdEwEB/wQFMAMBAf8wDQYJKoZIhvcNAQELBQADggEBAB8spzNn+4VU
tVxbdMaX+39Z50sc7uATmus16jmmHjhIHz+l/9GlJ5KqAMOx26mPZgfzG7oneL2b
VW+WgYUkTT3XEPFWnTp2RJwQao8/tYPXWEJDc0WVQHrpmnWOFKU/d3MqBgBm5y+6
jB81TU/RG2rVerPDWP+1MMcNNy0491CTL5XQZ7JfDJJ9CCmXSdtTl4uUQnSuv/Qx
Cea13BX2ZgJc7Au30vihLhub52De4P/4gonKsNHYdbWjg7OWKwNv/zitGDVDB9Y2
CMTyZKG3XEu5Ghl1LEnI3QmEKsqaCLv12BnVjbkSeZsMnevJPs1Ye6TjjJwdik5P
o/bKiIz+Fq8=
-----END CERTIFICATE-----
`;

const writers = {
  ingest: ["GOALIE_INGEST_DATABASE_URL", "fhfh_epoch_ingest"],
  automatic: ["GOALIE_AUTOMATIC_DATABASE_URL", "fhfh_epoch_automatic"],
  editor: ["GOALIE_EDITOR_DATABASE_URL", "fhfh_epoch_editor"],
} as const;

export class GoalieWriterUnavailableError extends Error {}

export type GoalieWriterRole = keyof typeof writers;
const pools = new Map<GoalieWriterRole, Pool>();

function trustedProductionPoolerRoots(): string[] {
  // The pinned Node 22 runtime exposes this API. The repository still uses Node 18 type definitions.
  const { getCACertificates } = tls as typeof tls & { getCACertificates?: (type: "default") => string[] };
  if (!getCACertificates) throw new GoalieWriterUnavailableError("The production pooler requires a current Node 22 runtime.");
  // Supplying ca replaces Node's defaults, so carry forward the active defaults for this host-scoped addition.
  return [...getCACertificates("default"), supabaseRoot2021];
}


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
  const port = Number(url.port || 5432);
  const isProductionPooler = hostname.toLowerCase() === productionPooler && port === 5432
    && user === login + "." + productionProject;
  const pool = new Pool({
    host: socket ?? hostname,
    port,
    database,
    user,
    password: decodeURIComponent(url.password),
    ssl: local ? false : {
      ...(isProductionPooler ? { ca: trustedProductionPoolerRoots() } : {}),
      rejectUnauthorized: true,
      checkServerIdentity: (_name, certificate) => tls.checkServerIdentity(hostname, certificate),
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
