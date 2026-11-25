import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { getInstanceRole } from "../../../bridge/handlers/shared/communication.js";
import { getActiveClients } from "../../../bridge/handlers/shared/registry.js";
import { MCP_HTTP_ENABLED, SERVER_NAME, serverStartTime } from "../../../config.js";
import { SERVER_VERSION } from "../../../version.js";
import { registerBridgeTool } from "../../register.js";
import { toolTextResponse } from "../../factory.js";

export default function register(server: McpServer): void {
  registerBridgeTool(server, "get-bridge-status", {
    title: "Get MCP bridge status",
    description: "Check the bridge version, MCP transport, role, uptime, and local client count. Works with zero connected Roblox clients.",
    inputSchema: z.object({}).default({}),
    hostOnly: true,
    annotations: { openWorldHint: false },
  }, () => {
    const role = getInstanceRole();
    const transport = MCP_HTTP_ENABLED ? "streamable-http" : "stdio";
    const clientCount = role === "primary" ? getActiveClients().length : null;
    const uptimeSeconds = Math.max(0, Math.floor((Date.now() - serverStartTime) / 1000));
    const data = { name: SERVER_NAME, version: SERVER_VERSION, transport, role, uptimeSeconds, clientCount };

    return {
      ...toolTextResponse([
        `${data.name} ${data.version}`,
        `Transport: ${transport}`,
        `Role: ${role}`,
        `Uptime: ${uptimeSeconds} seconds`,
        clientCount === null ? "Client count is tracked by the primary bridge." : `Connected clients: ${clientCount}`,
      ].join("\n")),
      structuredContent: { data },
    };
  });
}
