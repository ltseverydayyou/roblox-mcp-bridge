import type { IncomingMessage, ServerResponse } from "node:http";
import { GetResponseOfIdFromClient, SendArbitraryDataToClient } from "../../../bridge/handlers/shared/communication.js";
import { getActiveClients } from "../../../bridge/handlers/shared/registry.js";
import { readJsonBody } from "../../body.js";

function reply(res: ServerResponse, status: number, data: unknown): void {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(data));
}

const reads = new Set(["children", "properties", "attributes", "tags", "search", "ancestors", "classes"]);
const edits = new Set(["property", "attribute", "removeAttribute", "addTag", "removeTag", "rename", "reparent", "clone", "create", "destroy", "clearChildren", "group", "ungroup"]);
const kinds = new Set(["string", "boolean", "number", "Vector2", "Vector3", "Color3", "CFrame", "UDim", "UDim2", "BrickColor", "NumberRange", "Rect", "NumberSequence", "ColorSequence", "PhysicalProperties", "Font", "Ray", "Vector2int16", "Vector3int16", "EnumItem", "Instance", "nil"]);
const validId = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 128;
const validName = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 256;

async function dispatch(res: ServerResponse, clientId: unknown, jobId: unknown, type: string, data: Record<string, unknown>): Promise<void> {
  const client = getActiveClients().find(entry => entry.clientId === clientId);
  if (!client) return reply(res, 404, { error: "This Roblox client disconnected." });
  if (client.jobId !== jobId) return reply(res, 409, { error: "This client switched games. Refresh the tree." });
  const abort = new AbortController();
  const close = () => abort.abort();
  res.once("close", close);
  try {
    const id = SendArbitraryDataToClient(type, data, undefined, client.clientId);
    if (!id || id === "INVALID_CLIENT") return reply(res, 404, { error: "This Roblox client disconnected." });
    const response = await GetResponseOfIdFromClient(id, 15000, abort.signal);
    if (response.error) return reply(res, 502, { error: response.error });
    if (!response.data) return reply(res, 502, { error: "Explorer needs the current Roblox connector. Reload the loader in this client." });
    reply(res, 200, response.data);
  } catch (error) {
    reply(res, 502, { error: (error as Error).message });
  } finally { res.off("close", close); }
}

export async function GET(_req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  const operation = url.searchParams.get("operation") || "";
  const debugId = url.searchParams.get("debugId") || undefined;
  const filter = url.searchParams.get("filter") || "";
  const offset = Number(url.searchParams.get("offset") ?? "0");
  const limit = Number(url.searchParams.get("limit") ?? "30");
  if (!reads.has(operation) || (debugId && !validId(debugId)) ||
      filter.length > 160 || !Number.isSafeInteger(offset) || offset < 0 || offset > 2_000_000 ||
      !Number.isInteger(limit) || limit < 1 || limit > 50 || (operation === "search" && !filter.trim())) {
    return reply(res, 400, { error: "Invalid Explorer request." });
  }
  await dispatch(res, url.searchParams.get("clientId"), url.searchParams.get("jobId"), "explore-instances", { operation, debugId, filter, offset, limit });
}

export async function POST(req: IncomingMessage, res: ServerResponse, _url: URL): Promise<void> {
  let originMatches = true;
  if (req.headers.origin) {
    try { originMatches = new URL(req.headers.origin).host === req.headers.host; } catch { originMatches = false; }
  }
  if (!req.headers["content-type"]?.startsWith("application/json") ||
      req.headers["sec-fetch-site"] === "cross-site" ||
      !originMatches) {
    return reply(res, 403, { error: "Explorer edits require a same-origin JSON request." });
  }
  let body: Record<string, unknown>;
  try { body = await readJsonBody<Record<string, unknown>>(req, 16384); }
  catch { return reply(res, 400, { error: "Invalid Explorer edit body." }); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return reply(res, 400, { error: "Invalid Explorer edit." });
  const { operation, debugId, targetId, name, kind, value, clientId, jobId, confirmed, ids } = body;
  if (typeof operation !== "string" || !edits.has(operation) || confirmed !== true ||
      !validId(debugId) || (targetId !== undefined && !validId(targetId)) ||
      (["property", "attribute", "removeAttribute", "addTag", "removeTag", "rename", "create"].includes(operation) && !validName(name)) ||
      (["property", "attribute"].includes(operation) && (typeof kind !== "string" || !kinds.has(kind) || (typeof value !== "string" && value !== null) || (typeof value === "string" && value.length > 4096))) ||
      (["reparent", "clone"].includes(operation) && !validId(targetId)) ||
      (operation === "group" && (!Array.isArray(ids) || ids.length < 1 || ids.length > 50 || !ids.every(validId)))) {
    return reply(res, 400, { error: "Invalid or unconfirmed Explorer edit." });
  }
  await dispatch(res, clientId, jobId, "edit-explorer-instance", { operation, debugId, targetId, name, kind, value, ids, confirmed: true });
}
