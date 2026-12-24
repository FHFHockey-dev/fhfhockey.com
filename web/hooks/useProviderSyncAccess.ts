import type { ProviderSyncAccess } from "lib/integrations/providerSyncAccess";
import { useAccountAccess } from "./useAccountAccess";

export function useProviderSyncAccess(options: { entitlementOnly?: boolean; accountId?: string } = {}) {
  return useAccountAccess<ProviderSyncAccess>(`/api/v1/account/provider-sync${options.entitlementOnly ? "?entitlementOnly=true" : ""}`, options.accountId);
}
