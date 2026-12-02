import crypto from "node:crypto";
import { WebSocket } from "ws";
import { TOOL_RESPONSE_TIMEOUT } from "../../../config.js";
import type { DispatchResult, InstanceRole, RobloxClient, RobloxResponse, ResponseResolver } from "../../types.js";
import { getClientById, resolveTargetClient } from "./registry.js";
import { requestContext } from "../../request-context.js";
import { isRiskModeEnabled } from "../../risk-mode.js";
import { loadClientDecompilerPolicy } from "../../../decompiler/client-policy.js";

export class BridgeError extends Error {
  constructor(public code: string, message: string) { super(message); }
}

const MAX_PENDING = 100;
let instanceRole: InstanceRole = "primary";
let relaySocket: WebSocket | null = null;
export const httpResponseResolvers = new Map<string, ResponseResolver>();
export const requestToClientId = new Map<string, string>();
export const relayClients = new Set<WebSocket>();
export const relayRequestOrigin = new Map<string, WebSocket>();
export const secondaryResponseResolvers = new Map<string, ResponseResolver>();
const timers = new Map<string, NodeJS.Timeout>();
const completions = new Map<string, RobloxResponse>();
const busyClients = new Map<string, string>();
const deferred = new Map<string, string[]>();

export function getInstanceRole(): InstanceRole { return instanceRole; }
export function setInstanceRole(role: InstanceRole): void { instanceRole = role; }
export function getRelaySocket(): WebSocket | null { return relaySocket; }
export function setRelaySocket(ws: WebSocket | null): void { relaySocket = ws; }

function commandId(message: string): string { try { return JSON.parse(message).id ?? ""; } catch { return ""; } }
export function isCommandLive(message: string): boolean {
  try { const data = JSON.parse(message); return !data.deadlineAt || data.deadlineAt > Date.now(); } catch { return false; }
}

const riskAwareCommands = new Set([
  "execute", "get-data-by-code", "run-script", "recover-nil-scripts", "search-runtime-objects",
  "inspect-runtime-object", "inspect-connections", "inspect-loaded-modules", "remote-spy",
  "ensure-remote-spy", "state-observation",
]);

export function prepareClientCommand(message: string, data = JSON.parse(message)): string {
  if (data.type === "get-script-content") data.decompilePolicy = loadClientDecompilerPolicy();
  else if (data.useSavedRisk === undefined) return message;
  if (data.useSavedRisk !== undefined && data.userConfirmedRisk !== true && isRiskModeEnabled()) data.userConfirmedRisk = true;
  delete data.useSavedRisk;
  return JSON.stringify(data);
}

export function takeHttpCommands(client: RobloxClient): string[] {
  const commands = client.pendingHttpCommands.filter(isCommandLive);
  client.pendingHttpCommands = [];
  return commands;
}

function finishRequest(id: string): void {
  const timer = timers.get(id);
  if (timer) clearTimeout(timer);
  timers.delete(id);
  const clientId = requestToClientId.get(id);
  requestToClientId.delete(id);
  relayRequestOrigin.delete(id);
  if (!clientId) return;
  const client = getClientById(clientId);
  if (client) client.pendingHttpCommands = client.pendingHttpCommands.filter((message) => commandId(message) !== id && isCommandLive(message));
  const waiting = (deferred.get(clientId) ?? []).filter((message) => commandId(message) !== id && isCommandLive(message));
  deferred.set(clientId, waiting);
  if (busyClients.get(clientId) === id) {
    busyClients.delete(clientId);
    const next = waiting.shift();
    if (next && client) {
      try { SendToClient(client, next); } catch (error) { handleRobloxResponse({ id: commandId(next), error: String(error), code: "SEND_FAILED" }); }
    }
  }
  if (!waiting.length) deferred.delete(clientId);
}

export function failClientRequests(clientId: string): void {
  busyClients.delete(clientId);
  deferred.delete(clientId);
  const client = getClientById(clientId);
  if (client) client.pendingHttpCommands = [];
  for (const [id, target] of requestToClientId) if (target === clientId) handleRobloxResponse({ id, error: "The target client disconnected.", code: "CLIENT_DISCONNECTED" });
}

export function resetPrimaryState(): void {
  busyClients.clear(); deferred.clear();
  for (const [id, resolve] of httpResponseResolvers) resolve({ id, error: "Bridge state reset.", code: "BRIDGE_RESET" });
  for (const timer of timers.values()) clearTimeout(timer);
  timers.clear(); completions.clear(); busyClients.clear(); deferred.clear();
  httpResponseResolvers.clear(); requestToClientId.clear(); relayClients.clear(); relayRequestOrigin.clear();
}
export function resetSecondaryState(): void {
  for (const [id, resolve] of secondaryResponseResolvers) resolve({ id, error: "Relay state reset.", code: "BRIDGE_RESET" });
  secondaryResponseResolvers.clear();
}

export function SendToClient(target: RobloxClient, message: string): void {
  if (!isCommandLive(message)) throw new BridgeError("REQUEST_EXPIRED", "The queued command expired before delivery.");
  const data = JSON.parse(message);
  if (data.type === "get-script-content" && target.supportedTools && !target.supportedTools.includes("get-script-mapping-state")) {
    throw new BridgeError("CONNECTOR_UPDATE_REQUIRED", "Reload the updated connector to apply the selected decompiler method.");
  }
  if (data.mutating && busyClients.has(target.clientId) && busyClients.get(target.clientId) !== data.id) {
    const queue = deferred.get(target.clientId) ?? [];
    if (queue.length >= MAX_PENDING) throw new BridgeError("QUEUE_FULL", "This client's mutation queue is full. Wait for existing requests to finish.");
    queue.push(message); deferred.set(target.clientId, queue); return;
  }
  if (data.mutating) busyClients.set(target.clientId, data.id);
  try {
  if (target.transport === "ws" && target.ws?.readyState === WebSocket.OPEN) target.ws.send(prepareClientCommand(message, data));
  else if (target.transport === "http") {
    target.pendingHttpCommands = target.pendingHttpCommands.filter(isCommandLive);
    if (target.pendingHttpCommands.length >= MAX_PENDING) throw new BridgeError("QUEUE_FULL", "This client's HTTP command queue is full. No commands were discarded.");
    target.pendingHttpCommands.push(message);
    const waiter = target.pendingPollResolve;
    if (waiter) { target.pendingPollResolve = null; waiter(takeHttpCommands(target)); }
  } else throw new BridgeError("CLIENT_DISCONNECTED", "The target client disconnected before delivery.");
  } catch (error) {
    if (busyClients.get(target.clientId) === data.id) busyClients.delete(target.clientId);
    throw error;
  }
}

export function trackRequest(id: string, clientId: string, deadlineAt: number): void {
  if (requestToClientId.has(id)) throw new BridgeError("DUPLICATE_REQUEST", "This request ID is already in flight.");
  requestToClientId.set(id, clientId);
  const timer = setTimeout(() => handleRobloxResponse({ id, error: "The request deadline expired. Execution may already have started; check its job before retrying.", code: "REQUEST_EXPIRED" }), Math.max(1, deadlineAt - Date.now()));
  timer.unref(); timers.set(id, timer);
}

export function GetResponseOfIdFromClient(id: string, timeoutMs: number = TOOL_RESPONSE_TIMEOUT, signal?: AbortSignal): Promise<RobloxResponse> {
  const cached = completions.get(id);
  if (cached) { completions.delete(id); return Promise.resolve(cached); }
  return new Promise((resolve) => {
    let settled = false;
    const map = instanceRole === "secondary" ? secondaryResponseResolvers : httpResponseResolvers;
    const done: ResponseResolver = (data) => {
      if (settled) return;
      settled = true; clearTimeout(timer); signal?.removeEventListener("abort", abort); map.delete(id); finishRequest(id); resolve(data);
    };
    const abort = () => {
      if (instanceRole === "secondary" && relaySocket?.readyState === WebSocket.OPEN) relaySocket.send(JSON.stringify({ type: "cancel-request", cancelId: id }));
      done({ id, error: "Request cancelled. A running execution must be cancelled by its job ID.", code: "CANCELLED" });
    };
    const timer = setTimeout(() => done({ id, error: `Timed out after ${timeoutMs}ms. Check the job before retrying a mutation.`, code: "TIMEOUT" }), timeoutMs);
    map.set(id, done);
    if (signal?.aborted) abort(); else signal?.addEventListener("abort", abort, { once: true });
  });
}

export function cancelRequest(id: string): void {
  handleRobloxResponse({ id, error: "Request cancelled before completion.", code: "CANCELLED" });
}

export function SendArbitraryDataToClient(type: string, data: Record<string, unknown>, id?: string, clientId?: string): DispatchResult {
  const requestId = id ?? crypto.randomUUID();
  const context = requestContext();
  const deadlineAt = typeof data.deadlineAt === "number" ? data.deadlineAt : Date.now() + TOOL_RESPONSE_TIMEOUT;
  const mutating = ["execute", "get-data-by-code", "run-script", "stop-script", "cancel-job", "get-job", "inspect-module", "inspect-connections", "click-button", "type-text-box", "interact", "remote-spy", "watch-events", "stop-watching", "state-observation", "observe-action", "edit-explorer-instance"].includes(type);
  const message = { ...data, id: requestId, type, deadlineAt, mutating, agentId: context?.agentId ?? data.agentId ?? "default",
    useSavedRisk: context?.useSavedRisk && riskAwareCommands.has(type) ? true : undefined };
  if (instanceRole === "secondary") {
    if (relaySocket?.readyState !== WebSocket.OPEN) return null;
    relaySocket.send(JSON.stringify({ ...message, ...(clientId ? { targetClientId: clientId } : {}) }));
    return requestId;
  }
  const target = resolveTargetClient(clientId);
  if (!target) return clientId !== undefined ? "INVALID_CLIENT" : null;
  if (target.ready === false && !["get-connector-state"].includes(type)) throw new BridgeError("CONNECTOR_NOT_READY", "The connector is still initializing. Use wait-for-ready.");
  if (target.supportedTools && !target.supportedTools.includes(type)) throw new BridgeError("UNSUPPORTED_TOOL", `This connector does not support ${type}. Reload the current loader.`);
  trackRequest(requestId, target.clientId, deadlineAt);
  try { SendToClient(target, JSON.stringify(message)); }
  catch (error) { finishRequest(requestId); throw error; }
  return requestId;
}

export function handleRobloxResponse(data: RobloxResponse, fromClientId?: string): void {
  if (!data.id) return;
  const expected = requestToClientId.get(data.id);
  if (expected && fromClientId && expected !== fromClientId) return;
  const origin = relayRequestOrigin.get(data.id);
  if (origin?.readyState === WebSocket.OPEN) origin.send(JSON.stringify(data));
  else {
    const resolver = httpResponseResolvers.get(data.id);
    if (resolver) resolver(data);
    else if (expected) {
      if (completions.size >= 200) completions.delete(completions.keys().next().value!);
      completions.set(data.id, data);
      const timer = setTimeout(() => completions.delete(data.id), 10000); timer.unref();
    }
  }
  finishRequest(data.id);
}
