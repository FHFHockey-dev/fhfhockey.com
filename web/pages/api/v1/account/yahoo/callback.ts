import type { NextApiRequest, NextApiResponse } from "next";

import { handleLinkCallback } from "lib/integrations/accountLink";
import { buildYahooAccountRedirect, buildYahooCallbackUrl } from "lib/integrations/yahoo/oauth";

export default function handler(req: NextApiRequest, res: NextApiResponse) {
  return handleLinkCallback(req, res, {
    provider: "yahoo",
    providerName: "Yahoo",
    callbackUrl: buildYahooCallbackUrl(),
    buildRedirect: buildYahooAccountRedirect,
  });
}
