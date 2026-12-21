import crypto from "node:crypto";
import { BridgeError } from "../bridge/handlers/shared/communication.js";
import { getClientById } from "../bridge/handlers/shared/registry.js";
import { requestContext } from "../bridge/request-context.js";

const pages = new Map<string, { owner: string; entries: unknown[]; offset: number; used: number; bytes: number }>();
function owner(): string {
  const context = requestContext();
  const client = getClientById(context?.clientId ?? "");
  return JSON.stringify([context?.agentId ?? "default", context?.clientId, client?.sessionId, client?.placeId, client?.jobId]);
}

export function pageResults<T>(input: { cursor?: string; limit?: number }, entries?: T[]): { entries: T[]; total: number; hasMore: boolean; nextCursor?: string } {
  for (const [id, page] of pages) if (Date.now() - page.used > 120000) pages.delete(id);
  let id = input.cursor;
  let page = id ? pages.get(id) : undefined;
  if (id && !page) throw new BridgeError("STALE_CURSOR", "The cursor expired. Restart the search.");
  if (page && page.owner !== owner()) throw new BridgeError("CURSOR_OWNER_MISMATCH", "Use the clientId and agentId that created this cursor.");
  if (!page) {
    if (!entries) throw new BridgeError("STALE_CURSOR", "No search snapshot is available.");
    const bytes = Buffer.byteLength(JSON.stringify(entries));
    if (bytes > 1024 * 1024) throw new BridgeError("RESULT_LIMIT", "Search results exceeded the snapshot budget. Use a narrower query or lower maxResults.");
    while (pages.size >= 100 || [...pages.values()].reduce((n, entry) => n + entry.bytes, bytes) > 4 * 1024 * 1024) pages.delete(pages.keys().next().value!);
    id = crypto.randomUUID();
    page = { owner: owner(), entries, offset: 0, used: Date.now(), bytes };
    pages.set(id, page);
  }
  const limit = Math.max(1, Math.min(50, Math.floor(input.limit ?? 10)));
  const out: T[] = [];
  let chars = 0;
  while (page.offset < page.entries.length && out.length < limit) {
    const entry = page.entries[page.offset] as T;
    const size = JSON.stringify(entry).length;
    if (out.length && chars + size > 24000) break;
    out.push(entry); chars += size; page.offset++;
  }
  page.used = Date.now();
  const hasMore = page.offset < page.entries.length;
  if (!hasMore) pages.delete(id!);
  return { entries: out, total: page.entries.length, hasMore, ...(hasMore ? { nextCursor: id } : {}) };
}
