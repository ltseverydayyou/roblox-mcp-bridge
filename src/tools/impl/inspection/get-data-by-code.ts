import { registerBridgeTool } from "../../register.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { executorRiskError, describeResponse, sendAndWait } from "../../factory.js";
import { maxOutputCharsSchema, threadContextSchema } from "../../schemas.js";

export default function register(server: McpServer): void {
  registerBridgeTool(server,
    "get-data-by-code",
    {
      title: "Get data by code",
      description:
        "Execute Luau in the active Roblox client and return serialized raw Lua values. If the probe calls potentially detectable executor introspection/hooking methods, check the bridge owner's risk mode with list-clients. When off, ask the user for confirmation and set userConfirmedRisk=true. Safe targeted probes do not need the flag. Prefer specialized inspection tools when possible.",
      inputSchema: z.object({
        code: z
          .string()
          .describe(
            "Code to run in the Roblox client (MUST return one or more values). Return small, specific values — never whole instances or large tables. Return raw Lua values; the connector serializes them (do NOT JSONEncode yourself)."
          ),
        threadContext: threadContextSchema,
        timeout: z
          .number()
          .describe(
            "Timeout in milliseconds for the response (default: 15000, max: 120000). Increase for long-running operations like decompiling many modules."
          )
          .optional()
          .default(15000),
        maxOutputChars: maxOutputCharsSchema,
        userConfirmedRisk: z.boolean().optional().describe("Omit when risk mode is ON. Otherwise set true after the user approves these risky methods."),
      }),
    },
    async ({ code, threadContext, timeout, maxOutputChars, userConfirmedRisk }) => {
      const riskError = await executorRiskError(code, userConfirmedRisk);
      if (riskError) return riskError;
      console.error(`Executing code in thread ${threadContext}...`);
      const clampedTimeout = Math.min(Math.max(timeout, 1000), 120000);

      return sendAndWait({
        type: "get-data-by-code",
        data: { source: `setthreadidentity(${threadContext});${code}`, userConfirmedRisk: userConfirmedRisk === true },
        timeoutMs: clampedTimeout,
        maxOutputChars,
        stampClient: true,
        truncationHint: "Rerun get-data-by-code with code that returns fewer fields or pass a smaller maxOutputChars.",
        failureMessage: (response) =>
          "Failed to get data by code: " + describeResponse(response),
      });
    }
  );
}