import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGzip, constants } from "node:zlib";
import type { NextApiRequest, NextApiResponse } from "next";
import { PLANNING_RESPONSE_BYTE_BUDGET, PLANNING_STREAM_BYTE_LIMIT } from "./bridgeForecastWire";
import { PlanningDataTransportLimitError } from "./planningDataTransport";

/** A complete, single-generation JSON document. Stream larger documents to avoid the host's buffered response limit. */
export async function sendPlanningResponse(req: NextApiRequest, res: NextApiResponse, body: unknown): Promise<void> {
  const json = JSON.stringify(body);
  const size = Buffer.byteLength(json);
  if (size > PLANNING_STREAM_BYTE_LIMIT) throw new PlanningDataTransportLimitError();
  if (size <= PLANNING_RESPONSE_BYTE_BUDGET) {
    res.json(body);
    return;
  }

  const bytes = Buffer.from(json);
  function* chunks() {
    for (let start = 0; start < bytes.length; start += 64 * 1024) yield bytes.subarray(start, start + 64 * 1024);
  }
  const accepted = req.headers["accept-encoding"];
  const gzip = (Array.isArray(accepted) ? accepted.join(",") : accepted)?.split(",").some(token => {
    const [coding, quality = "1"] = token.trim().toLowerCase().split(/\s*;\s*q\s*=\s*/);
    return coding === "gzip" && Number(quality) > 0;
  });
  const vary = res.getHeader("Vary");
  res.setHeader("Vary", vary ? `${vary}, Accept-Encoding` : "Accept-Encoding");
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  if (gzip) res.setHeader("Content-Encoding", "gzip");
  const source = Readable.from(chunks());
  if (gzip) await pipeline(source, createGzip({ level: constants.Z_BEST_SPEED }), res);
  else await pipeline(source, res);
}
