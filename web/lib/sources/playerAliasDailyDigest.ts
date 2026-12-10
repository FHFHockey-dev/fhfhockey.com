import { createHash } from "node:crypto";

export type DigestCase = { name: string; team: string | null; occurrences: number; actions: Array<"review_identity" | "verify_membership"> };

export async function aliasMailDeliveryMode(db: any): Promise<"legacy" | "daily" | "paused"> {
  const configured = process.env.PLAYER_ALIAS_DAILY_DIGEST_ENABLED;
  if (configured !== undefined) return configured === "true" ? "daily" : "paused";

  // An older installation may have no daily ledger. Once cut over or claimed,
  // that ledger protects against legacy resends even if a deployment omits the flag.
  const active = await db.from("player_alias_digest_batches").select("id")
    .eq("recipient_key", "legacy").eq("provider_id", "cutover").limit(1);
  if (active.error) {
    if (["42P01", "PGRST205"].includes(active.error.code)) return "legacy";
    throw active.error;
  }
  if (active.data?.length) return "daily";
  const claimed = await db.from("player_alias_digest_batches").select("id").neq("recipient_key", "legacy").limit(1);
  if (claimed.error) throw claimed.error;
  return claimed.data?.length ? "daily" : "legacy";
}

export function aliasDigestRecipients(config: string | undefined): string[] {
  const recipients = new Set<string>();
  for (const entry of (config ?? "").split(/[,;]/)) {
    const mailbox = entry.trim().match(/^(?:[^<>]*<([^<>]+)>|([^<>]+))$/);
    const address = (mailbox?.[1] ?? mailbox?.[2] ?? "").trim().toLowerCase();
    if (!/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(address)) {
      throw new Error("Set PLAYER_ALIAS_REVIEW_EMAIL or CRON_REPORT_EMAIL_RECIPIENT to valid mailboxes.");
    }
    recipients.add(address);
  }
  return [...recipients];
}

export function aliasDigestRecipientKey(recipient: string): string {
  return createHash("sha256").update(recipient).digest("hex");
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function aliasDigestQueueUrl(): string {
  return new URL("/db/player-aliases", process.env.NEXT_PUBLIC_SITE_URL || process.env.SITE_URL || "https://fhfhockey.com").toString();
}

export function aliasDigestMessage(cases: DigestCase[], total: number, queueUrl: string) {
  const title = `${total} new or changed player alias ${total === 1 ? "case" : "cases"}`;
  const rows = cases.map(item => {
    const actions = item.actions.map(action => action === "verify_membership" ? "Verify team membership" : "Review identity").join(", ");
    return `<tr><td>${escapeHtml(item.name)}</td><td>${escapeHtml(item.team ?? "Unknown")}</td><td>${item.occurrences}</td><td>${actions}</td></tr>`;
  }).join("");
  const overflow = cases.length < total ? `<p>Showing ${cases.length} of ${total} cases. The review queue includes all pending occurrences.</p>` : "";
  return {
    subject: `FHFH: ${title}`,
    html: `<h1>${title}</h1>${overflow}<table><thead><tr><th>Name</th><th>Team</th><th>Occurrences needing review</th><th>Decision</th></tr></thead><tbody>${rows}</tbody></table><p><a href="${escapeHtml(queueUrl)}">Review all pending occurrences</a></p>`
  };
}
