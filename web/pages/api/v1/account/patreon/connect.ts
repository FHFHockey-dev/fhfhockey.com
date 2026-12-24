import type { NextApiRequest, NextApiResponse } from "next";

import { requireApiUser } from "lib/api/requireApiUser";
import {
  createPatreonAuthorizationRequest,
  sanitizePatreonNextPath,
} from "lib/integrations/patreon/oauth";

export default async function handler(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method Not Allowed" });
  }
  const user = await requireApiUser(req, res);
  if (!user) return;

  try {
    const next = sanitizePatreonNextPath(req.body?.next);
    const { authorizationUrl, browserCookie } = createPatreonAuthorizationRequest(req, user.id, next);
    res.setHeader("Set-Cookie", browserCookie);
    return res.status(200).json({ authorizationUrl });
  } catch (error) {
    console.error("Patreon connect failed", error);
    return res.status(500).json({
      error: "Patreon authorization could not be started.",
      code: "PATREON_CONNECT_UNAVAILABLE",
    });
  }
}
