import fs from "node:fs";
import path from "node:path";
import { getRobloxMcpConfigDir } from "../platform/config-dir.js";

export type ClientDecompilerPolicy = { method: "builtin" | "bytecode" | "auto"; useHash: boolean };
const defaults: ClientDecompilerPolicy = { method: "builtin", useHash: false };
const file = () => process.env.ROBLOX_MCP_CLIENT_DECOMPILER_POLICY_FILE || path.join(getRobloxMcpConfigDir(), "client-decompiler-policy.json");

export function normalizeClientDecompilerPolicy(value: unknown): ClientDecompilerPolicy {
  const input = value && typeof value === "object" ? value as Partial<ClientDecompilerPolicy> : {};
  return {
    method: input.method === "bytecode" || input.method === "auto" ? input.method : "builtin",
    useHash: input.useHash === true,
  };
}

export function loadClientDecompilerPolicy(): ClientDecompilerPolicy {
  try { return normalizeClientDecompilerPolicy(JSON.parse(fs.readFileSync(file(), "utf8"))); }
  catch { return { ...defaults }; }
}

export function saveClientDecompilerPolicy(value: unknown): ClientDecompilerPolicy {
  const policy = normalizeClientDecompilerPolicy(value);
  const target = file();
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temp = target + ".tmp";
  fs.writeFileSync(temp, JSON.stringify(policy, null, 2) + "\n");
  fs.renameSync(temp, target);
  return policy;
}
