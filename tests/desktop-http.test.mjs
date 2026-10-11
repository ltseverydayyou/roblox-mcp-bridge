import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

test("desktop HTTP starts without stdin and accepts a real MCP SDK connection", { timeout: 15000 }, async () => {
  const listener = createServer();
  await new Promise(resolve => listener.listen(0, "127.0.0.1", resolve));
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  const root = fileURLToPath(new URL("../", import.meta.url));
  const child = spawn(process.execPath, ["dist/index.js", "--transport", "http", "--port", String(port)], { cwd: root, env: { ...process.env, ROBLOX_MCP_HOST: "127.0.0.1", ROBLOX_MCP_PORT: String(port), ROBLOX_MCP_UPDATE_CHECK: "false" }, stdio: ["ignore", "ignore", "pipe"] });
  let errors = "";
  child.stderr.on("data", data => { errors = (errors + data).slice(-4000); });
  const sdk = new Client({ name: "desktop-test", version: "1" });
  try {
    let ready = false;
    for (let attempt = 0; attempt < 50; attempt++) {
      assert.equal(child.exitCode, null, errors);
      try { ready = (await fetch(`http://127.0.0.1:${port}/api/status`)).ok; } catch { }
      if (ready) break;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(ready, errors);
    await sdk.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`)));
    const list = await sdk.listTools();
    assert.ok(list.tools.some(tool => tool.name === "run-script"));
    const result = await sdk.callTool({ name: "list-clients", arguments: { agentId: "desktop-agent" } });
    assert.deepEqual(result.structuredContent.data.clients, []);
    assert.equal(result.structuredContent.isError, false);
  } finally {
    await sdk.close();
    const exited = once(child, "exit");
    child.kill();
    await exited;
  }
});
