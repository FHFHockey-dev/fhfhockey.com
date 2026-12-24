import type { NextApiRequest, NextApiResponse } from "next";

import { handleLinkCallback } from "lib/integrations/accountLink";
import { buildPatreonAccountRedirect, buildPatreonCallbackUrl } from "lib/integrations/patreon/oauth";

export default function handler(req: NextApiRequest, res: NextApiResponse) {
  return handleLinkCallback(req, res, {
    provider: "patreon",
    providerName: "Patreon",
    callbackUrl: buildPatreonCallbackUrl(req),
    buildRedirect: buildPatreonAccountRedirect,
  });
}
