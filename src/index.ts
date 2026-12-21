#!/usr/bin/env node
import { MCP_HTTP_ENABLED, SERVER_HOST, WS_PORT } from "./config.js";

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { boot } from "./bridge/boot.js";
import { installServerLogCapture } from "./http/server-logs.js";
import { createMcpServer } from "./mcp-server.js";
import { startAutomaticUpdateChecks } from "./update/checker.js";
import { SERVER_VERSION } from "./version.js";

// Install log capture early so all console.error calls are buffered.
installServerLogCapture();

const server = createMcpServer();

if (MCP_HTTP_ENABLED) {
  console.error(`[MCP] Server v${SERVER_VERSION} using localhost Streamable HTTP at http://${SERVER_HOST}:${WS_PORT}/mcp.`);
} else {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`[MCP] Server v${SERVER_VERSION} started via stdio (PID ${process.pid}).`);
}

void boot();
startAutomaticUpdateChecks();