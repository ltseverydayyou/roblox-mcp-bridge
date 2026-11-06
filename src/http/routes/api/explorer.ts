import type { IncomingMessage, ServerResponse } from "node:http";
import { GetResponseOfIdFromClient, SendArbitraryDataToClient } from "../../../bridge/handlers/shared/communication.js";
import { getActiveClients } from "../../../bridge/handlers/shared/registry.js";

function reply(res: ServerResponse, status: number, data: unknown): void {
  if (res.destroyed) return;
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(data));
}

export async function GET(_req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  const operation = url.searchParams.get("operation");
  const debugId = url.searchParams.get("debugId") || undefined;
  const filter = url.searchParams.get("filter") || "";
  const offset = Number(url.searchParams.get("offset") ?? "0");
  const limit = Number(url.searchParams.get("limit") ?? "30");
  if ((operation !== "children" && operation !== "properties") || (debugId && debugId.length > 128) ||
      filter.length > 100 || !Number.isSafeInteger(offset) || offset < 0 || offset > 1_000_000 ||
      !Number.isInteger(limit) || limit < 1 || limit > 50) {
    return reply(res, 400, { error: "Invalid Explorer request." });
  }

  const client = getActiveClients().find(entry => entry.clientId === url.searchParams.get("clientId"));
  if (!client) return reply(res, 404, { error: "This Roblox client disconnected." });
  if (client.jobId !== url.searchParams.get("jobId")) {
    return reply(res, 409, { error: "This client switched games. Refresh the tree." });
  }

  const abort = new AbortController();
  res.once("close", () => abort.abort());
  try {
    const id = SendArbitraryDataToClient("explore-instances", { operation, debugId, filter, offset, limit }, undefined, client.clientId);
    if (!id || id === "INVALID_CLIENT") return reply(res, 404, { error: "This Roblox client disconnected." });
    const response = await GetResponseOfIdFromClient(id, 15000, abort.signal);
    if (response.error) return reply(res, 502, { error: response.error });
    if (!response.data) return reply(res, 502, { error: "Explorer needs the current Roblox connector. Reload the loader in this client." });
    reply(res, 200, response.data);
  } catch (error) {
    reply(res, 502, { error: (error as Error).message });
  }
}
