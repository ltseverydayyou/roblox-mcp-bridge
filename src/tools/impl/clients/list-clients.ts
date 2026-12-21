import { registerBridgeTool } from "../../register.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import crypto from "crypto";
import { WebSocket } from "ws";
import {
  getInstanceRole,
  getRelaySocket,
  GetResponseOfIdFromClient,
} from "../../../bridge/handlers/shared/communication.js";
import { getActiveClients, formatActiveClientListForTool } from "../../../bridge/handlers/shared/registry.js";
import { isRiskModeEnabled, riskModeSummary } from "../../../bridge/risk-mode.js";
import { toolTextResponse } from "../../factory.js";
import { NO_CLIENT_ERROR } from "../../errors.js";

export default function register(server: McpServer): void {
  registerBridgeTool(server,
    "list-clients",
    {
      title: "List connected Roblox clients",
      description:
        "List connected Roblox clients with clientId, session metadata and the owner's current risk mode. Use before set-active-client when multiple clients are connected or the target is unknown.",
    },
    async () => {
      if (getInstanceRole() === "secondary") {
        const id = crypto.randomUUID();
        const socket = getRelaySocket();
        if (socket && socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ id, type: "list-clients" }));
          const response = await GetResponseOfIdFromClient(id);
          if (response?.error || !response?.output) {
            return toolTextResponse(response?.error ?? "Failed to list clients.", {}, true);
          }
          const result = toolTextResponse(response.output);
          if (response.data !== undefined) result.structuredContent = { data: response.data };
          return result;
        }
        return NO_CLIENT_ERROR;
      }

      const enabled = isRiskModeEnabled();
      return {
        content: [{ type: "text" as const, text: riskModeSummary(enabled) + "\n" + formatActiveClientListForTool() }],
        structuredContent: { data: { riskModeEnabled: enabled, clients: getActiveClients().map(({ ws, pendingHttpCommands, pendingPollResolve, ...client }) => client) } },
      };
    }
  );
}
