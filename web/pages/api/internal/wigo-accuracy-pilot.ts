import handler from "lib/wigoPilot/handler";

export const config = { api: { bodyParser: { sizeLimit: "1kb" } }, maxDuration: 60 };
export default handler;
