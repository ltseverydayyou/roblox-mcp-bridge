import { getClientById } from "./registry.js";
import { SendArbitraryDataToClient, GetResponseOfIdFromClient } from "./communication.js";
import { getScriptSourceIndex, upsertScriptSources } from "./script-source-store.js";

type MappingState = "idle" | "running" | "stopping" | "stopped" | "completed" | "failed";
type MappingJob = { state: MappingState; total: number; processed: number; failed: number; error?: string; cancelled: boolean };
const jobs = new Map<string, MappingJob>();

export function getScriptMappingStatus(clientId: string) {
  const job = jobs.get(clientId);
  return job ? { state: job.state, total: job.total, processed: job.processed, failed: job.failed, error: job.error }
    : { state: "idle" as const, total: 0, processed: 0, failed: 0 };
}

export function stopScriptMapping(clientId: string) {
  const job = jobs.get(clientId);
  if (job?.state === "running") { job.cancelled = true; job.state = "stopping"; }
  return getScriptMappingStatus(clientId);
}

export function startScriptMapping(clientId: string) {
  const client = getClientById(clientId);
  if (!client) throw new Error("Client not found.");
  if (!client.supportedTools?.includes("get-script-mapping-state")) throw new Error("Reload the updated connector before starting decompilation.");
  const old = jobs.get(clientId);
  if (old?.state === "running" || old?.state === "stopping") throw new Error("Decompilation is already running.");
  for (const [id, job] of jobs) if (!getClientById(id) && job.state !== "running" && job.state !== "stopping") jobs.delete(id);
  const identity = { clientId, placeId: client.placeId, jobId: client.jobId };
  const transportId = client.transportId;
  const sameConnection = () => getClientById(clientId) === client && client.jobId === identity.jobId && client.transportId === transportId;
  const index = getScriptSourceIndex(identity);
  const candidates = index.scripts.filter(s => !s.sourceAvailable && s.sourceError === "Source mapping pending.");
  if (!candidates.length) {
    if (!index.mappedSources) throw new Error("No decompilable scripts discovered yet. Refresh after discovery or open a script individually.");
    jobs.set(clientId, { state: "completed", total: 0, processed: 0, failed: 0, cancelled: false });
    upsertScriptSources(identity, { hasFinishedMapping: true, sourcesToMap: 0, processedSources: 0, skippedSources: 0 });
    return getScriptMappingStatus(clientId);
  }
  const job: MappingJob = { state: "running", total: candidates.length, processed: 0, failed: 0, cancelled: false };
  jobs.set(clientId, job);
  const publish = (finished: boolean) => upsertScriptSources(identity, {
    hasFinishedMapping: finished, sourcesToMap: job.total, processedSources: job.processed, skippedSources: job.failed,
  });
  publish(false);
  void (async () => {
    try {
      for (const script of candidates) {
        if (job.cancelled) break;
        if (!sameConnection()) throw new Error("Client disconnected or changed.");
        const id = SendArbitraryDataToClient("get-script-content", {
          debugId: script.debugId, startLine: 1, maxLines: 1, deadlineAt: Date.now() + 90_000,
        }, undefined, clientId);
        if (!id || id === "INVALID_CLIENT") throw new Error("Client disconnected.");
        const result = await GetResponseOfIdFromClient(id, 90_000);
        if (result.code === "TIMEOUT" || result.code === "REQUEST_EXPIRED" || result.code === "CLIENT_DISCONNECTED" || result.code === "DECOMPILER_BUSY") {
          throw new Error(result.error || "Decompilation interrupted.");
        }
        job.processed++;
        if (result.error || result.output === undefined) {
          job.failed++;
          job.error = result.error || "No source returned.";
        }
        if (!sameConnection()) throw new Error("Client disconnected or changed.");
        publish(false);
        await new Promise(resolve => setTimeout(resolve, 150));
      }
      job.state = job.cancelled ? "stopped" : "completed";
      if (sameConnection()) publish(job.state === "completed" && job.failed === 0 && !getScriptSourceIndex(identity).scripts.some(s => !s.sourceAvailable && s.sourceError === "Source mapping pending."));
    } catch (error) {
      job.state = "failed";
      job.error = error instanceof Error ? error.message : String(error);
      if (sameConnection()) publish(false);
    }
  })();
  return getScriptMappingStatus(clientId);
}
