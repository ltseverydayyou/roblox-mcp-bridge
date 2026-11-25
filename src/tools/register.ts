import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { getInstanceRole } from "../bridge/handlers/shared/communication.js";
import { getActiveClientId, resolveTargetClient } from "../bridge/handlers/shared/registry.js";
import { requestContext, withClientMutation, withRequestContext } from "../bridge/request-context.js";

const hostTools = new Set(["list-clients", "set-active-client", "check-for-updates", "get-roblox-api-resources", "fetch-roblox-api-reference", "import-chatgpt-files", "list-roblox-windows", "screenshot-window", "wait-for-ready"]);
const mutableTools = new Set(["set-active-client", "import-chatgpt-files", "execute", "execute-file", "execute-chatgpt-luau", "get-data-by-code", "get-job", "inspect-module", "click-button", "type-text-box", "remote-spy", "inspect-connections", "run-script", "stop-script", "cancel-job", "interact", "watch-events", "stop-watching", "state-observation", "observe-action"]);
const routes = {
  clientId: z.string().min(1).optional().describe("Exact connected client ID. Pins this request independently of other agents and dashboard selections."),
  agentId: z.string().min(1).max(100).optional().describe("Stable identifier for this agent's client selection and owned jobs/scripts. Reuse it throughout the workflow."),
};
const resultSchema = z.object({
  data: z.unknown(),
  clientId: z.string().optional(),
  sessionId: z.string().optional(),
  placeId: z.number().optional(),
  jobId: z.string().optional(),
  requestId: z.string(),
  isError: z.boolean(),
});

export function registerBridgeTool<S extends z.ZodType>(server: McpServer, name: string, config: { inputSchema?: S; hostOnly?: boolean; [key: string]: any }, handler: (input: z.infer<S>, extra: any) => any): void {
  const { hostOnly, ...toolConfig } = config;
  const host = hostOnly || hostTools.has(name);
  const routesToClient = !host || name === "wait-for-ready";
  let schema: any = toolConfig.inputSchema ?? z.object({});
  if (!hostOnly) {
    if (schema instanceof z.ZodObject) schema = schema.safeExtend(name === "set-active-client" ? { agentId: routes.agentId } : routes);
    else if (schema instanceof z.ZodDiscriminatedUnion) schema = z.discriminatedUnion(schema.def.discriminator, schema.options.map((entry: any) => entry.safeExtend(routes)) as any);
  }
  const mutates = mutableTools.has(name);
  server.registerTool(name, {
    ...toolConfig,
    inputSchema: schema,
    outputSchema: resultSchema,
    annotations: { readOnlyHint: !mutates, destructiveHint: mutates, idempotentHint: !mutates, openWorldHint: true, ...config.annotations },
  }, async (input: any, extra: any) => withRequestContext({ agentId: input.agentId ?? "default", signal: extra?.signal, useSavedRisk: true }, async () => {
    const selected = hostOnly ? undefined : input.clientId ?? (routesToClient ? getActiveClientId() : undefined);
    const local = getInstanceRole() === "primary" && routesToClient ? resolveTargetClient(selected) : null;
    const pinned = local?.clientId ?? selected;
    if (!host && getInstanceRole() === "primary" && !local) {
      const text = selected ? "The requested client is disconnected. Call list-clients and choose an active client." : "No Roblox clients are connected.";
      return { content: [{ type: "text" as const, text }], structuredContent: { data: { code: "CLIENT_DISCONNECTED", message: text }, requestId: requestContext()!.requestId, isError: true }, isError: true };
    }
    return withRequestContext({ ...requestContext()!, clientId: pinned }, async () => {
      const invoke = async () => {
        let result: any;
        try { result = await handler(input, extra); }
        catch (error) {
          const message = String((error as Error).message ?? error);
          result = { content: [{ type: "text", text: message }], structuredContent: { data: { code: (error as { code?: string }).code ?? "TOOL_ERROR", message } }, isError: true };
        }
        const context = requestContext()!;
        const text = result.content?.filter((item: any) => item.type === "text").map((item: any) => item.text).join("\n") ?? "";
        let data: unknown = result.structuredContent?.data ?? result.structuredContent;
        if (data === undefined) {
          try { data = JSON.parse(text); } catch { data = { text }; }
        }
        return { ...result, structuredContent: { data, ...(pinned ? { clientId: pinned } : {}), ...(local ? { sessionId: local.sessionId, placeId: local.placeId, jobId: local.jobId } : {}), requestId: context.requestId, isError: result.isError === true } };
      };
      return mutates && pinned ? withClientMutation(pinned, invoke, extra?.signal) : invoke();
    });
  }));
}
