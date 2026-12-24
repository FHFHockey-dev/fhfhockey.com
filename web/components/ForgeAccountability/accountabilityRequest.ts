import { ACCOUNTABILITY_API } from "lib/forge-accountability/accountabilityContract";

/** `code` is the API's own reason, so the page can tell "not available" from "failed". */
export class AccountabilityRequestError extends Error { constructor(message: string, readonly code: string | null) { super(message); } }

/** Parameters go out in a fixed order without empty values, so equal views share one cached response. */
export async function readAccountability<T>(query: Record<string, string | undefined>, signal?: AbortSignal): Promise<T> {
  const params = new URLSearchParams(Object.entries(query).filter((entry): entry is [string, string] => !!entry[1]).sort(([a], [b]) => a.localeCompare(b)));
  const response = await fetch(`${ACCOUNTABILITY_API}?${params}`, { signal }), body = await response.json().catch(() => null);
  if (!response.ok || body?.success !== true) throw new AccountabilityRequestError(body?.error ?? "Accuracy results could not be loaded.", body?.code ?? null);
  return body as T;
}
