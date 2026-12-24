import type { NextApiRequest, NextApiResponse } from "next";

import { refuseOtherPerson, refuseUsedLink, takePendingLink } from "lib/integrations/accountLink";
import {
  buildPatreonAccountRedirect,
  buildPatreonCallbackUrl,
  exchangePatreonAuthorizationCode,
  PatreonApiError,
  verifyPatreonOAuthState,
} from "lib/integrations/patreon/oauth";
import { connectPatreonAccount } from "lib/integrations/patreon/sync";

/** Our own words. Anything else in an error may be Patreon's, and is neither shown nor logged. */
const ALREADY_LINKED = [
  "This Patreon identity is already linked to another FHFH account.",
  "This Patreon membership is already linked to another FHFH account.",
];

function readState(state: string) {
  try {
    return verifyPatreonOAuthState(state);
  } catch {
    return null;
  }
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const pending = await takePendingLink(req, res, {
    provider: "patreon",
    providerName: "Patreon",
    callbackUrl: buildPatreonCallbackUrl(req),
  });
  if (!pending) return;
  // The checked signed-in person, who is also the one who asked. Everything below is for this person only.
  const userId = pending.personId;

  try {
    const state = readState(pending.state);
    if (!state) return refuseUsedLink(res, "Patreon");
    if (state.userId !== userId) return refuseOtherPerson(res);

    // Patreon accepts a code once, so a second try with a copy of this link ends here.
    const token = await exchangePatreonAuthorizationCode(req, pending.code);
    const result = await connectPatreonAccount({ userId, token });
    return res.status(200).json({
      status: "connected",
      next: buildPatreonAccountRedirect(
        pending.next,
        "connected",
        result.snapshot.isEligibleSupporter
          ? "Patreon linked and supporter eligibility is active."
          : "Patreon linked. No active paid supporter entitlement was found for the configured campaign.",
      ),
    });
  } catch (error) {
    if (error instanceof PatreonApiError && ALREADY_LINKED.includes(error.message)) {
      return res.status(409).json({ error: error.message, code: "PATREON_ALREADY_LINKED" });
    }
    console.warn("Patreon connection could not be finished", {
      errorType: error instanceof Error ? error.name : "unknown",
      status: error instanceof PatreonApiError ? error.statusCode : undefined,
    });
    return res.status(502).json({
      error: "Patreon connection could not be completed. Please try again.",
      code: "PATREON_LINK_FAILED",
    });
  }
}
