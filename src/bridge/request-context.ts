import { AsyncLocalStorage } from "node:async_hooks";
import crypto from "node:crypto";

export interface RequestContext {
  clientId?: string;
  agentId: string;
  requestId: string;
  signal?: AbortSignal;
  useSavedRisk?: boolean;
}

const contexts = new AsyncLocalStorage<RequestContext>();
const selections = new Map<string, { clientId: string; remote: boolean; used: number }>();
const locks = new Map<string, Promise<void>>();

export function requestContext(): RequestContext | undefined {
  return contexts.getStore();
}

export function withRequestContext<T>(context: Partial<RequestContext>, callback: () => T): T {
  return contexts.run({ agentId: "default", requestId: crypto.randomUUID(), ...context }, callback);
}

export function getAgentSelection(): { clientId: string; remote: boolean } | undefined {
  const agentId = requestContext()?.agentId;
  if (!agentId || agentId === "default") return undefined;
  const entry = selections.get(agentId);
  if (!entry) return undefined;
  entry.used = Date.now();
  return entry;
}

export function setAgentSelection(clientId: string, remote: boolean): boolean {
  const agentId = requestContext()?.agentId;
  if (!agentId || agentId === "default") return false;
  if (selections.size >= 1000 && !selections.has(agentId)) {
    throw new Error("SELECTION_LIMIT: use explicit clientId; this bridge already holds 1000 agent selections.");
  }
  selections.set(agentId, { clientId, remote, used: Date.now() });
  return true;
}

export function clearAgentSelections(clientId?: string): void {
  if (!clientId) selections.clear();
  else for (const [id, entry] of selections) if (entry.clientId === clientId) selections.delete(id);
}

export async function withClientMutation<T>(clientId: string, callback: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  const previous = locks.get(clientId) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => { release = resolve; });
  const chain = previous.catch(() => {}).then(() => current);
  locks.set(clientId, chain);
  try {
    let abort!: () => void;
    const cancelled = new Promise<never>((_, reject) => {
      abort = () => reject(signal?.reason ?? new Error("Request cancelled."));
      if (signal?.aborted) abort(); else signal?.addEventListener("abort", abort, { once: true });
    });
    try { await (signal ? Promise.race([previous, cancelled]) : previous); }
    finally { signal?.removeEventListener("abort", abort); }
    signal?.throwIfAborted();
    return await callback();
  } finally {
    release();
    void chain.then(() => { if (locks.get(clientId) === chain) locks.delete(clientId); });
  }
}
