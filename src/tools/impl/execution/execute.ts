import { registerBridgeTool } from "../../register.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { executorRiskError, sendFireAndForget } from "../../factory.js";
import { threadContextSchema } from "../../schemas.js";

export default function register(server: McpServer): void {
  registerBridgeTool(server,
    "execute",
    {
      title: "Execute Code in the Roblox Game Client",
      description:
        "Execute Luau in the active Roblox client and return an execution job ID; poll get-job for errors, logs and return values. If the source calls potentially detectable executor introspection/hooking methods (for example getgc, getnilinstances, getconnections, getloadedmodules, hookfunction, hookmetamethod, registry/debug closure APIs), check the bridge owner's risk mode with list-clients. When off, ask the user for confirmation and set userConfirmedRisk=true. Safe code does not need this flag.",
      inputSchema: z.object({
        code: z
          .string()
          .describe(
            "The code to execute in the Roblox Game Client. Returns an execution job ID. Use get-job to retrieve completion, errors, logs, and return values."
          ),
        threadContext: threadContextSchema,
        idempotencyKey: z.string().min(1).max(100).optional().describe("Reuse this key when retrying the same execution; check its job before retrying."),
        userConfirmedRisk: z.boolean().optional().describe("Omit when risk mode is ON. Otherwise set true after the user approves these risky methods."),
      }),
    },
    async ({ code, threadContext, userConfirmedRisk, idempotencyKey }) => {
      const riskError = await executorRiskError(code, userConfirmedRisk);
      if (riskError) return riskError;
      console.error(`Executing code in thread ${threadContext}...`);
      return sendFireAndForget({
        type: "execute",
        data: { source: code, threadContext, userConfirmedRisk: userConfirmedRisk === true, idempotencyKey },
        successMessage: `Code has been scheduled to be run in thread context ${threadContext}.`,
      });
    }
  );
}
