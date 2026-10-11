import { registerBridgeTool } from "../../register.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { detectRiskyExecutorMethods, riskConfirmationMessage, sendFireAndForget, toolTextResponse } from "../../factory.js";
import { threadContextSchema } from "../../schemas.js";

export default function register(server: McpServer): void {
  registerBridgeTool(server,
    "execute",
    {
      title: "Execute Code in the Roblox Game Client",
      description:
        "Execute Luau in the active Roblox client and return an execution job ID; poll get-job for errors, logs and return values. If the source calls potentially detectable executor introspection/hooking methods (for example getgc, getnilinstances, getconnections, getloadedmodules, hookfunction, hookmetamethod, registry/debug closure APIs), ask the user for confirmation first and set userConfirmedRisk=true. Safe code does not need this flag.",
      inputSchema: z.object({
        code: z
          .string()
          .describe(
            "The code to execute in the Roblox Game Client. Returns an execution job ID. Use get-job to retrieve completion, errors, logs, and return values."
          ),
        threadContext: threadContextSchema,
        idempotencyKey: z.string().min(1).max(100).optional().describe("Reuse this key when retrying the same execution; check its job before retrying."),
        userConfirmedRisk: z.boolean().optional().describe("Set true only after the user explicitly approves any risky executor methods detected in code."),
      }),
    },
    async ({ code, threadContext, userConfirmedRisk, idempotencyKey }) => {
      const riskyMethods = detectRiskyExecutorMethods(code);
      if (riskyMethods.length > 0 && userConfirmedRisk !== true) {
        return toolTextResponse(riskConfirmationMessage(riskyMethods), {}, true);
      }
      console.error(`Executing code in thread ${threadContext}...`);
      return sendFireAndForget({
        type: "execute",
        data: { source: code, threadContext, userConfirmedRisk: userConfirmedRisk === true, idempotencyKey },
        successMessage: `Code has been scheduled to be run in thread context ${threadContext}.`,
      });
    }
  );
}
