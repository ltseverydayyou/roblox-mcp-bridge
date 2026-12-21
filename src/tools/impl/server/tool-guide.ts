import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { registerBridgeTool } from "../../register.js";
import { toolTextResponse } from "../../factory.js";

const guides = {
  connection: [
    { tool: "get-bridge-status", use: "Check the transport, bridge version, and local connection count." },
    { tool: "list-clients", use: "Find the requested Roblox session and copy its exact clientId." },
    { tool: "get-connector-state", use: "Pass that clientId to check readiness and protocol support." },
  ],
  files: [
    { tool: "import-chatgpt-files", use: "Import the file the user asked to stage using its ChatGPT attachment object." },
    { tool: "read-imported-file", use: "Pass the returned localPath and sha256 to read part of the file. Continue at nextLine." },
  ],
  documentation: [
    { tool: "get-roblox-api-resources", use: "Find official Roblox and Luau reference URLs." },
    { tool: "fetch-roblox-api-reference", use: "Pass a reference URL and a query for matching lines." },
    { tool: "get-exploit-api", use: "Open the docs link for the named executor or standard." },
  ],
  screenshots: [
    { tool: "list-roblox-windows", use: "On Windows, get the PID when a specific Roblox window is requested." },
    { tool: "screenshot-window", use: "Pass the PID on Windows. On Android this captures the display through the Manager screenshot service." },
  ],
};

const topics = z.enum(["connection", "files", "documentation", "screenshots"]);

export default function register(server: McpServer): void {
  registerBridgeTool(server, "get-tool-guide", {
    title: "Get bridge tool guide",
    description: "Find the next tool calls for a connection, attachment, documentation, or screenshot task.",
    inputSchema: z.object({
      topic: topics.optional().describe("Workflow to show. Omit to list the topics."),
    }),
    hostOnly: true,
    annotations: { openWorldHint: false },
  }, ({ topic }) => {
    if (!topic) {
      const options = topics.options;
      return {
        ...toolTextResponse(`Available topics are ${options.join(", ")}.`),
        structuredContent: { data: { topics: options } },
      };
    }
    const steps = guides[topic];
    return {
      ...toolTextResponse(steps.map(({ tool, use }, i) => `${i + 1}. ${tool} — ${use}`).join("\n")),
      structuredContent: { data: { topic, steps } },
    };
  });
}
