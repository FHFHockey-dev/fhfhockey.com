import type { NextApiRequest, NextApiResponse } from "next";

import { refuseOtherPerson, refuseUsedLink, takePendingLink } from "lib/integrations/accountLink";
import { ProviderSyncAccessError, requireProviderSyncAccess } from "lib/integrations/providerSyncAccessServer";
import { YAHOO_PROVIDER } from "lib/integrations/yahoo/config";
import { syncYahooDiscovery } from "lib/integrations/yahoo/discovery";
import { YahooLiveDraftError } from "lib/integrations/yahoo/liveDraft";
import {
  buildYahooAccountRedirect,
  buildYahooCallbackUrl,
  consumeYahooOAuthTransaction,
  exchangeYahooAuthorizationCode,
} from "lib/integrations/yahoo/oauth";
import serviceRoleClient from "lib/supabase/server";
import type { Database } from "lib/supabase/database-generated.types";

type ConnectedAccountRow = Database["public"]["Tables"]["connected_accounts"]["Row"];

async function upsertYahooConnectedAccount(args: {
  userId: string;
  providerUserId?: string | null;
}): Promise<ConnectedAccountRow> {
  const { data: existingAccount, error: existingAccountError } = await serviceRoleClient
    .from("connected_accounts")
    .select("*")
    .eq("user_id", args.userId)
    .eq("provider", YAHOO_PROVIDER)
    .maybeSingle();

  if (existingAccountError) {
    throw new Error(`Failed to load existing Yahoo account row: ${existingAccountError.message}`);
  }

  if (existingAccount) {
    const { data, error } = await serviceRoleClient
      .from("connected_accounts")
      .update({
        status: "syncing",
        provider_user_id: args.providerUserId ?? existingAccount.provider_user_id,
        account_label: existingAccount.account_label || "Yahoo Fantasy",
        metadata: {
          ...((existingAccount.metadata || {}) as Record<string, unknown>),
          provider_user_id:
            args.providerUserId ?? existingAccount.provider_user_id ?? null,
        },
      })
      .eq("id", existingAccount.id)
      .select("*")
      .single();

    if (error || !data) {
      throw new Error(`Failed to update Yahoo account row: ${error?.message || "No data"}`);
    }

    return data;
  }

  const { data, error } = await serviceRoleClient
    .from("connected_accounts")
    .insert({
      user_id: args.userId,
      provider: YAHOO_PROVIDER,
      provider_user_id: args.providerUserId ?? null,
      account_label: "Yahoo Fantasy",
      status: "syncing",
      scopes: [],
      metadata: {
        provider_user_id: args.providerUserId ?? null,
      },
    })
    .select("*")
    .single();

  if (error || !data) {
    throw new Error(`Failed to create Yahoo account row: ${error?.message || "No data"}`);
  }

  return data;
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const pending = await takePendingLink(req, res, {
    provider: "yahoo",
    providerName: "Yahoo",
    callbackUrl: buildYahooCallbackUrl(),
  });
  if (!pending) return;
  // The checked signed-in person, who is also the one who asked. Everything below is for this person only.
  const userId = pending.personId;

  try {
    const transaction = await consumeYahooOAuthTransaction({
      browserBinding: pending.browserBinding,
      state: pending.state,
    }).catch(() => null);
    if (!transaction) return refuseUsedLink(res, "Yahoo");
    if (transaction.userId !== userId) return refuseOtherPerson(res);

    await requireProviderSyncAccess(userId);
    const tokenResponse = await exchangeYahooAuthorizationCode({
      code: pending.code,
      codeVerifier: transaction.pkceCodeVerifier,
      redirectUri: transaction.redirectUri,
    });
    const connectedAccount = await upsertYahooConnectedAccount({
      userId,
      providerUserId: tokenResponse.xoauth_yahoo_guid ?? null,
    });
    const summary = await syncYahooDiscovery({
      userId,
      connectedAccount,
      accessToken: tokenResponse.access_token,
      expiresAt: Number.isFinite(Number(tokenResponse.expires_in))
        ? new Date(Date.now() + Number(tokenResponse.expires_in) * 1000).toISOString()
        : null,
      refreshToken: tokenResponse.refresh_token,
      tokenType: tokenResponse.token_type ?? null,
      providerUserId: tokenResponse.xoauth_yahoo_guid ?? null,
      redirectUri: transaction.redirectUri,
    });

    return res.status(200).json({
      status: "connected",
      next: buildYahooAccountRedirect(
        pending.next,
        "connected",
        `Yahoo synced ${summary.teamCount} team${summary.teamCount === 1 ? "" : "s"} across ${summary.leagueCount} league${summary.leagueCount === 1 ? "" : "s"}.`,
      ),
    });
  } catch (error) {
    if (error instanceof ProviderSyncAccessError) {
      return res.status(error.statusCode).json({ error: error.message, code: error.code });
    }
    console.warn("Yahoo connection could not be finished", {
      errorCode: error instanceof YahooLiveDraftError ? error.code : "yahoo_connection_failed",
      errorType: error instanceof Error ? error.name : "unknown",
    });
    return res.status(502).json({
      error: "Yahoo connection could not be completed. Please try again.",
      code: "YAHOO_LINK_FAILED",
    });
  }
}
