import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { registerBridgeTool } from "../../register.js";
import { detectRiskyExecutorMethods, sendAndWait, toolTextResponse, riskConfirmationMessage } from "../../factory.js";
import { maxOutputCharsSchema, threadContextSchema } from "../../schemas.js";
import { getActiveClientId, getClientById } from "../../../bridge/handlers/shared/registry.js";
import { getInstanceRole } from "../../../bridge/handlers/shared/communication.js";

const target = { path: z.string().optional(), debugId: z.string().optional() };
const timeout = z.number().int().min(1).max(120000).optional().default(10000);
const output = { maxOutputChars: maxOutputCharsSchema };

export default function register(server: McpServer): void {
  function tool<S extends z.ZodType>(name: string, description: string, schema: S, type = name) {
    registerBridgeTool(server, name, { title: name, description, inputSchema: schema }, async (input: any) => sendAndWait({ type, data: input, timeoutMs: (input.timeoutMs ?? 14000) + 1000, maxOutputChars: input.maxOutputChars }));
  }
  registerBridgeTool(server, "run-script", {
    title: "Run a managed script",
    description: "Start or replace an agent-owned named Luau script. Use scope:connect, scope:spawn, scope:new, scope:set, scope:cleanup, and scope:wait to register resources for stop-script cleanup. Arbitrary unregistered resources cannot be cleaned automatically. Returns a job ID; poll get-job for errors/results.",
    inputSchema: z.object({ name: z.string().min(1).max(100), code: z.string().min(1), threadContext: threadContextSchema, idempotencyKey: z.string().min(1).max(100).optional(), userConfirmedRisk: z.boolean().optional(), ...output }),
  }, async ({ code, ...input }) => {
    const methods = detectRiskyExecutorMethods(code);
    if (methods.length && input.userConfirmedRisk !== true) return toolTextResponse(riskConfirmationMessage(methods), {}, true);
    return sendAndWait({ type: "run-script", data: { ...input, source: code }, maxOutputChars: input.maxOutputChars });
  });
  tool("get-job", "Read execution status, captured output, return values, and compile/runtime errors. Completed jobs expire after 15 minutes. operation=delete releases a stopped/completed job.", z.object({ jobId: z.string(), operation: z.enum(["status", "delete"]).optional().default("status"), ...output }));
  tool("cancel-job", "Cooperatively cancel an agent-owned job and close its registered scope. A non-yielding Luau thread cannot be guaranteed to stop.", z.object({ jobId: z.string(), ...output }));
  tool("list-jobs", "List bounded execution jobs owned by this agent.", z.object({ cursor: z.string().optional(), limit: z.number().int().min(1).max(50).optional().default(20), ...output }));
  tool("list-running-scripts", "List managed scripts with live scopes owned by this agent, including scripts whose initial chunk returned.", z.object(output));
  tool("stop-script", "Stop a named managed script owned by this agent and clean its registered resources.", z.object({ name: z.string(), ...output }));
  tool("get-connector-state", "Report connector readiness, versions, session, character readiness and supported tool names.", z.object(output));
  registerBridgeTool(server, "wait-for-ready", {
    title: "Wait for connector readiness",
    description: "Wait for this explicitly selected client to finish registering its handlers. Pins the target; never switches clients during the wait.",
    inputSchema: z.object({ timeoutMs: timeout, ...output }),
  }, async ({ timeoutMs, maxOutputChars }) => {
    const end = Date.now() + timeoutMs;
    do {
      if (getInstanceRole() === "primary") {
        const client = getClientById(getActiveClientId() ?? "");
        if (!client) return toolTextResponse("CLIENT_DISCONNECTED: reconnect and select the client.", {}, true);
        if (client.ready !== false) {
          const data = { ready: true, clientId: client.clientId, connectorVersion: client.connectorVersion ?? "legacy", protocolVersion: client.protocolVersion ?? 1, supportedTools: client.supportedTools ?? [] };
          return { content: [{ type: "text" as const, text: JSON.stringify(data) }], structuredContent: { data } };
        }
      } else {
        const result = await sendAndWait({ type: "get-connector-state", data: {}, timeoutMs: Math.max(1, Math.min(1000, end - Date.now())), maxOutputChars });
        if (!result.isError && (result.structuredContent?.data as { ready?: boolean } | undefined)?.ready === true) return result;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    } while (Date.now() < end);
    return toolTextResponse("WAIT_TIMEOUT: connector did not become ready.", {}, true);
  });
  tool("wait-for-instance", "Wait for a path or DebugId to resolve with a bounded timeout.", z.object({ ...target, timeoutMs: timeout, ...output }));
  tool("wait-for-property", "Wait until a property equals a primitive value or typed Vector3/Vector2/Color3/CFrame/UDim/UDim2/EnumItem descriptor.", z.object({ ...target, property: z.string(), value: z.unknown(), timeoutMs: timeout, ...output }));
  tool("wait-for-gui", "Wait until a GUI target and its ancestors are visible and have a nonzero size.", z.object({ ...target, timeoutMs: timeout, ...output }));
  tool("wait-for-character", "Wait for LocalPlayer.Character to exist in this client.", z.object({ timeoutMs: timeout, ...output }));
  tool("watch-events", "Create a bounded agent-owned event watch for selected properties, child changes, console, or character changes. Use get-events with the returned cursor; watches expire automatically.", z.object({ targets: z.array(z.object({ ...target, properties: z.array(z.string()).max(20).optional() })).max(20).optional(), includeChildren: z.boolean().optional().default(false), includeConsole: z.boolean().optional().default(false), includeCharacter: z.boolean().optional().default(false), throttleMs: z.number().int().min(20).max(5000).optional().default(100), ttlSeconds: z.number().int().min(1).max(1800).optional().default(300), ...output }));
  tool("get-events", "Read this agent's bounded event buffer using sequence cursors. Reports dropped=true when older events have expired from the buffer.", z.object({ cursor: z.number().int().min(0).optional().default(0), limit: z.number().int().min(1).max(50).optional().default(30), ...output }));
  tool("stop-watching", "Disconnect an agent-owned event watch and release its timer.", z.object({ watchId: z.string(), ...output }));
  tool("interact", "Perform a keyboard tap/down/up, pointer click/move, touch tap, or ProximityPrompt activation using supported client APIs. Input tools do not guess unsupported executor behavior.", z.object({ action: z.enum(["key", "pointer", "touch", "prompt"]), key: z.string().optional(), state: z.enum(["tap", "down", "up", "move"]).optional(), holdMs: z.number().int().min(0).max(2000).optional().default(50), x: z.number().optional(), y: z.number().optional(), button: z.enum(["left", "right"]).optional(), ...target, ...output }));
}
