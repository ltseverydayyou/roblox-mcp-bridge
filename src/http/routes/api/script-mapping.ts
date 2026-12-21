import type { IncomingMessage, ServerResponse } from "http";
import { getScriptMappingStatus, startScriptMapping, stopScriptMapping } from "../../../bridge/handlers/shared/script-mapping.js";
import { loadClientDecompilerPolicy, saveClientDecompilerPolicy } from "../../../decompiler/client-policy.js";
import { readJsonBody } from "../../body.js";

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

export function GET(_req: IncomingMessage, res: ServerResponse, url: URL) {
  json(res, 200, { policy: loadClientDecompilerPolicy(), ...getScriptMappingStatus(url.searchParams.get("clientId") || "") });
}

export async function POST(req: IncomingMessage, res: ServerResponse) {
  try {
    const body = await readJsonBody<{ action?: string; clientId?: string; policy?: unknown }>(req);
    if (body.action === "save") return json(res, 200, { policy: saveClientDecompilerPolicy(body.policy) });
    if (!body.clientId) return json(res, 400, { error: "Select a client first." });
    if (body.action === "start") return json(res, 200, startScriptMapping(body.clientId));
    if (body.action === "stop") return json(res, 200, stopScriptMapping(body.clientId));
    return json(res, 400, { error: "Invalid mapping action." });
  } catch (error) {
    json(res, 400, { error: error instanceof Error ? error.message : String(error) });
  }
}
