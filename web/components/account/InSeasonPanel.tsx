import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useProviderSyncAccess } from "hooks/useProviderSyncAccess";
import supabase from "lib/supabase/client";
import { requireAccountSession } from "lib/user-settings/requireAccountSession";

type Subscription = { subscriptionId: string; cancelledAt: string | null; billingStoppedAt: string | null; stopComplete: boolean };
type PendingCancellation = { requestId: string; savedAt: number };

// Unresolved cancellation IDs survive a same-tab reload for the same session owner
// only. Foreign, malformed or stale entries are discarded, never reattached.
const cancellationStorageKey = "fhfh:in-season-cancellation:v1";
const cancellationMaxAgeMs = 24 * 60 * 60 * 1000;
// Lowercase v4, as crypto.randomUUID() emits and the cancel route accepts.
const cancellationRequestId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
function cancellationStorage() { try { return window.sessionStorage; } catch { return null; } }
function saveCancellations(ownerId: string | null, pending: Record<string, PendingCancellation>) {
  try {
    if (!ownerId || Object.keys(pending).length === 0) cancellationStorage()?.removeItem(cancellationStorageKey);
    else cancellationStorage()?.setItem(cancellationStorageKey, JSON.stringify({ ownerId, requests: pending }));
  } catch { /* Mounted in-memory continuity still applies without storage. */ }
}
function restoreCancellations(ownerId: string, now = Date.now()) {
  const pending: Record<string, PendingCancellation> = {};
  try {
    const saved: unknown = JSON.parse(cancellationStorage()?.getItem(cancellationStorageKey) ?? "null");
    const requests = saved && typeof saved === "object" && "ownerId" in saved && saved.ownerId === ownerId && "requests" in saved ? saved.requests : null;
    for (const [subscriptionId, entry] of Object.entries(requests && typeof requests === "object" ? requests : {})) {
      const { requestId, savedAt } = (entry ?? {}) as Partial<PendingCancellation>;
      if (/^sub_[a-zA-Z0-9]{1,150}$/.test(subscriptionId) && typeof requestId === "string" && cancellationRequestId.test(requestId)
        && Number.isSafeInteger(savedAt) && savedAt! <= now && now - savedAt! < cancellationMaxAgeMs) pending[subscriptionId] = { requestId, savedAt: savedAt! };
    }
  } catch { /* Corrupt state is dropped below. */ }
  saveCancellations(ownerId, pending);
  return pending;
}

export default function InSeasonPanel({ accountId }: { accountId: string }) {
  const { status, access, refresh } = useProviderSyncAccess({ entitlementOnly: true, accountId });
  const syncAccess = useProviderSyncAccess({ accountId });
  const [available, setAvailable] = useState(false);
  const [monthlyAvailable, setMonthlyAvailable] = useState(false);
  const [monthlyReason, setMonthlyReason] = useState("disabled");
  const [initialAmount, setInitialAmount] = useState<number | null>(null);
  const [subscriptions, setSubscriptions] = useState<Subscription[] | null>(null);
  const [managementError, setManagementError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const epoch = useRef(0);
  // True while someone else, or nobody, was signed in, so there is something to load again.
  const away = useRef(false);
  const cancellationIds = useRef<Record<string, PendingCancellation>>({});
  const invalidate = useCallback(() => { epoch.current++; }, []);
  const loadManagement = useCallback(async (requestEpoch: number) => {
    try {
      const session = await requireAccountSession(accountId).catch((refusal) => {
        if (requestEpoch === epoch.current) away.current = true;
        throw refusal;
      });
      if (requestEpoch !== epoch.current) return;
      const response = await fetch("/api/v1/account/in-season/subscriptions", { headers: { Authorization: `Bearer ${session.access_token}` } });
      const body = await response.json();
      if (requestEpoch !== epoch.current) return;
      if (!response.ok || !Array.isArray(body?.data?.subscriptions)) throw new Error("Billing details could not be loaded. Please try again.");
      setSubscriptions(body.data.subscriptions); setManagementError(null);
    } catch { if (requestEpoch === epoch.current) setManagementError("Billing details could not be loaded. Please try again."); }
  }, [accountId]);
  const reload = useCallback(async () => {
    const requestEpoch = epoch.current;
    try {
      const response = await fetch("/api/v1/account/in-season/checkout");
      const body = await response.json();
      if (requestEpoch !== epoch.current) return;
      if (!response.ok) throw new Error("Unavailable");
      setAvailable(body?.data?.seasonPassAvailable === true);
      setMonthlyAvailable(body?.data?.monthlyAvailable === true);
      setMonthlyReason(body?.data?.monthlyReason ?? "disabled");
      setInitialAmount(Number.isSafeInteger(body?.data?.initialMonthlyAmountCents) ? body.data.initialMonthlyAmountCents : null);
      if (body?.data?.managementAvailable === true) await loadManagement(requestEpoch);
      else { setSubscriptions(null); setManagementError(null); }
    } catch { if (requestEpoch === epoch.current) { setAvailable(false); setMonthlyAvailable(false); setSubscriptions(null); setManagementError("Billing availability could not be checked. Please try again."); } }
  }, [loadManagement]);
  useEffect(() => {
    cancellationIds.current = restoreCancellations(accountId);
    void reload();
    const listener = supabase.auth.onAuthStateChange((event, session) => {
      const ownerId = event === "SIGNED_OUT" ? null : session?.user?.id ?? null;
      // The opening event only repeats the stored sign-in, which may already be someone else's.
      if (event === "INITIAL_SESSION" && ownerId) return;
      // A renewed sign-in changes nothing here: an answer may be on its way.
      if (ownerId === accountId && !away.current) return;
      away.current = ownerId !== accountId;
      if (ownerId !== accountId) { cancellationIds.current = {}; saveCancellations(null, {}); }
      invalidate(); setBusy(false); setMessage(null); setConfirming(null);
      setAvailable(false); setMonthlyAvailable(false); setSubscriptions(null); setManagementError(null);
      // The page opens a new panel for the next person; this one never loads their billing.
      if (ownerId === accountId) void reload();
    });
    return () => { invalidate(); listener.data.subscription.unsubscribe(); };
  }, [accountId, invalidate, reload]);

  async function checkout(plan: "season_pass" | "monthly") {
    const requestEpoch = epoch.current;
    setBusy(true); setMessage(null);
    try {
      const session = await requireAccountSession(accountId);
      if (requestEpoch !== epoch.current) return;
      const response = await fetch("/api/v1/account/in-season/checkout", { method: "POST", headers: { Authorization: `Bearer ${session.access_token}`, "Content-Type": "application/json" }, body: JSON.stringify({ plan }) });
      const body = await response.json();
      if (requestEpoch !== epoch.current) return;
      if (!response.ok) throw new Error(typeof body?.error === "string" ? body.error : "Checkout is unavailable. Please try again.");
      if (body?.data?.url) {
        const url = new URL(body.data.url);
        const host = plan === "monthly" ? "invoice.stripe.com" : "checkout.stripe.com";
        if (url.protocol !== "https:" || url.hostname !== host || url.username || url.password || url.port) throw new Error("Checkout returned an invalid destination.");
        await requireAccountSession(accountId);
        window.location.assign(url.href);
      } else {
        setMessage(body?.data?.state === "expired" ? "That checkout expired. You can try again." : "Checking payment confirmation. Access begins after payment is verified.");
        void refresh();
      }
    } catch (error) { if (requestEpoch === epoch.current) setMessage(error instanceof Error ? error.message : "Checkout is unavailable."); }
    finally { if (requestEpoch === epoch.current) setBusy(false); }
  }

  async function cancel(subscriptionId: string) {
    const requestEpoch = epoch.current;
    setBusy(true); setMessage(null);
    try {
      const session = await requireAccountSession(accountId);
      if (requestEpoch !== epoch.current) return;
      if (!cancellationRequestId.test(cancellationIds.current[subscriptionId]?.requestId ?? "")) cancellationIds.current[subscriptionId] = { requestId: crypto.randomUUID(), savedAt: Date.now() };
      const { requestId } = cancellationIds.current[subscriptionId];
      saveCancellations(accountId, cancellationIds.current);
      const response = await fetch("/api/v1/account/in-season/cancel", { method: "POST",
        headers: { Authorization: `Bearer ${session.access_token}`, "Content-Type": "application/json" }, body: JSON.stringify({ subscriptionId, requestId }) });
      const body = await response.json();
      if (requestEpoch !== epoch.current) return;
      if (!response.ok || body?.data?.accepted !== true) throw new Error(body?.error ?? "Cancellation could not be confirmed. Please try again.");
      delete cancellationIds.current[subscriptionId]; saveCancellations(accountId, cancellationIds.current);
      setConfirming(null);
      setMessage("Cancellation saved. This subscription's access has ended. Check its billing stop status below. Your independent supporter access and saved plans remain unchanged.");
      void refresh(); await loadManagement(requestEpoch);
    } catch (error) { if (requestEpoch === epoch.current) setMessage(error instanceof Error ? error.message : "Cancellation could not be confirmed. Please try again."); }
    finally { if (requestEpoch === epoch.current) setBusy(false); }
  }

  const freeSync = syncAccess.status === "ready" && syncAccess.access?.eligible === true && syncAccess.access.reason === "rollout_free";
  const showPlans = syncAccess.status === "ready" && !freeSync && status === "ready" && access?.eligible === false;

  return <section aria-labelledby="in-season-access-title">
    <h2 id="in-season-access-title">Sync access</h2>
    {freeSync && <p role="status">Yahoo and Fantrax sync are currently available without a paid membership. Your existing membership and billing controls remain below.</p>}
    {syncAccess.status === "error" && <p role="alert">Current sync availability could not be checked. <button type="button" onClick={() => void syncAccess.refresh()}>Retry sync availability</button></p>}
    {showPlans && <p>Choose $4.99 monthly or a $24.99 one-time season pass. Both plans end July 1, 2027 at midnight New York time.</p>}
    <p>Manual tools and your saved local plans remain available. Supported sync features vary by provider and tool.</p>
    {status === "idle" ? <p><Link href="/auth?mode=sign-in">Sign in to view your access</Link></p>
      : status === "loading" ? <p role="status">Checking your access…</p>
      : status === "error" ? <p role="alert">Your membership could not be verified. <button type="button" onClick={() => void refresh()}>Try again</button></p>
      : access?.eligible ? <p role="status">Premium sync is active for your account. Your existing supporter and retained access still apply.</p>
      : showPlans ? <div>
        <h3>Season pass · $24.99</h3>
        <p>One payment for access until July 1, 2027. No automatic renewal.</p>
        <button type="button" disabled={!available || busy} onClick={() => void checkout("season_pass")}>Buy season pass · $24.99</button>
        {!available && <p>Season-pass checkout is not available yet.</p>}
        <h3>Monthly · $4.99</h3>
        <p>Monthly billing ends with the season, with no July charge or offseason renewal. Cancellation ends access immediately.</p>
        {monthlyAvailable && initialAmount !== null && <p>Estimated first charge: ${(initialAmount / 100).toFixed(2)}. Review the exact amount on Stripe before paying.</p>}
        <button type="button" disabled={!monthlyAvailable || busy} onClick={() => void checkout("monthly")}>{monthlyAvailable ? "Start monthly · $4.99" : "Monthly checkout coming soon"}</button>
        {monthlyReason === "below_verified_minimum" && <p>Monthly signup is temporarily unavailable because the first charge is below the payment minimum. We will not round it up or carry a balance.</p>}
        {monthlyReason === "season_ended" && <p>Monthly signup has closed for the season.</p>}
      </div> : null}
    {subscriptions && subscriptions.length > 0 && <section aria-label="Monthly billing management">
      <h3>Manage monthly billing</h3>
      {subscriptions.map((subscription, index) => <div key={subscription.subscriptionId}>
        <p>Monthly subscription {index + 1}</p>
        {subscription.cancelledAt || subscription.billingStoppedAt
          ? <p>{subscription.cancelledAt ? "This subscription's access has ended. " : "Billing stop requested. Payment-specific access is shown above. "}{subscription.stopComplete ? "Billing stop completed." : "Billing stop is pending."}</p>
          : <button type="button" disabled={busy} onClick={() => setConfirming(subscription.subscriptionId)}>Cancel monthly access</button>}
      </div>)}
    </section>}
    {confirming && <div role="alertdialog" aria-label="Confirm monthly cancellation">
      <p>Cancellation ends this subscription&apos;s access immediately. Refund requests are reviewed manually. Independent supporter access and saved plans remain available.</p>
      <button type="button" disabled={busy} onClick={() => void cancel(confirming)}>Confirm cancellation</button>
      <button type="button" disabled={busy} onClick={() => setConfirming(null)}>Keep monthly access</button>
    </div>}
    {managementError && <p role="alert">{managementError}</p>}
    {message && <p role="status">{message}</p>}
    <p><button type="button" disabled={busy} onClick={() => { void refresh(); void syncAccess.refresh(); void reload(); }}>Refresh access</button></p>
  </section>;
}
