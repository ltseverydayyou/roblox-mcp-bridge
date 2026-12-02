import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { createServer } from "node:http";
import { GET, POST } from "../dist/http/routes/api/script-mapping.js";
import { GET as getSource } from "../dist/http/routes/api/scripts/source.js";
import { registerClient, getClientById, resetRegistry } from "../dist/bridge/handlers/shared/registry.js";
import { prepareClientCommand, takeHttpCommands, handleRobloxResponse, SendArbitraryDataToClient, resetPrimaryState } from "../dist/bridge/handlers/shared/communication.js";
import { getScriptSourceIndex, upsertScriptSources } from "../dist/bridge/handlers/shared/script-source-store.js";

test("discovery is passive; saved policy controls single and sequential bulk requests", async t => {
  const temp = mkdtempSync(join(tmpdir(), "mcp-mapping-"));
  process.env.ROBLOX_MCP_CLIENT_DECOMPILER_POLICY_FILE = join(temp, "policy.json");
  const clientId = registerClient({ username: "Fixture", userId: 1, placeId: 1, jobId: "job", placeName: "Fixture", transport: "http", supportedTools: ["get-script-content", "get-script-mapping-state"] });
  const client = getClientById(clientId);
  const identity = { clientId, placeId: 1, jobId: "job" };
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname === "/source") void getSource(req, res, url);
    else void (req.method === "POST" ? POST : GET)(req, res, url);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = "http://127.0.0.1:" + server.address().port;
  const post = async body => {
    const res = await fetch(origin, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ clientId, ...body }) });
    return { status: res.status, data: await res.json() };
  };
  const status = async () => (await fetch(origin + "?clientId=" + clientId)).json();
  const next = async () => {
    for (let i = 0; i < 200; i++) {
      const queued = takeHttpCommands(client);
      if (queued.length) {
        assert.equal(queued.length, 1);
        return JSON.parse(prepareClientCommand(queued[0]));
      }
      await sleep(10);
    }
    throw new Error("No command");
  };
  const respond = command => {
    upsertScriptSources(identity, { scripts: [{ debugId: command.debugId, path: "Workspace." + command.debugId, source: "return 1" }] });
    handleRobloxResponse({ id: command.id, output: "return 1" }, clientId);
  };
  const untilState = async state => {
    for (let i = 0; i < 200; i++) {
      const current = await status();
      if (current.state === state) return current;
      await sleep(10);
    }
    throw new Error("State not reached: " + state);
  };
  t.after(async () => {
    resetPrimaryState();
    resetRegistry();
    await new Promise(resolve => server.close(resolve));
    delete process.env.ROBLOX_MCP_CLIENT_DECOMPILER_POLICY_FILE;
    rmSync(temp, { recursive: true, force: true });
  });
  assert.deepEqual((await status()).policy, { method: "builtin", useHash: false });
  upsertScriptSources(identity, { scripts: ["A", "B", "C", "D"].map(debugId => ({ debugId, path: "Workspace." + debugId, sourceAvailable: false, sourceError: debugId === "D" ? "Source is unavailable in the current client context." : "Source mapping pending." })) });
  assert.equal(getScriptSourceIndex(identity).mappedSources, 0);
  assert.equal(getScriptSourceIndex(identity).processedSources, 0);
  assert.deepEqual(takeHttpCommands(client), []);
  await post({ action: "save", policy: { method: "bytecode", useHash: true } });
  assert.deepEqual(JSON.parse(readFileSync(process.env.ROBLOX_MCP_CLIENT_DECOMPILER_POLICY_FILE, "utf8")), { method: "bytecode", useHash: true });

  const direct = fetch(origin + "/source?clientId=" + clientId + "&debugId=A");
  const cmd = await next();
  assert.equal(cmd.type, "get-script-content");
  assert.deepEqual(cmd.decompilePolicy, { method: "bytecode", useHash: true });
  respond(cmd);
  assert.equal((await (await direct).json()).source, "return 1");

  const agentId = SendArbitraryDataToClient("get-script-content", { debugId: "A", decompilePolicy: { method: "auto" } }, undefined, clientId);
  const agent = await next();
  assert.equal(agent.id, agentId);
  assert.deepEqual(agent.decompilePolicy, { method: "bytecode", useHash: true });
  respond(agent);

  assert.equal((await post({ action: "start" })).status, 200);
  const first = await next();
  assert.equal(first.debugId, "B");
  assert.deepEqual(takeHttpCommands(client), []);
  assert.equal((await post({ action: "start" })).status, 400);
  assert.equal((await post({ action: "stop" })).data.state, "stopping");
  respond(first);
  await untilState("stopped");
  assert.deepEqual(takeHttpCommands(client), []);

  await post({ action: "save", policy: { method: "builtin", useHash: false } });
  assert.equal((await post({ action: "start" })).status, 200);
  const second = await next();
  assert.equal(second.debugId, "C");
  assert.deepEqual(second.decompilePolicy, { method: "builtin", useHash: false });
  respond(second);
  const result = await untilState("completed");
  assert.equal(result.failed, 0);
  assert.equal(getScriptSourceIndex(identity).mappedSources, 3);
  assert.equal(getScriptSourceIndex(identity).hasFinishedMapping, true);
  assert.equal((await post({ action: "start" })).data.state, "completed");
  assert.deepEqual(takeHttpCommands(client), []);
  upsertScriptSources(identity, { scripts: [{ debugId: "E", path: "Workspace.E", sourceAvailable: false, sourceError: "Source mapping pending." }] });
  assert.equal(getScriptSourceIndex(identity).hasFinishedMapping, false);
  assert.deepEqual(takeHttpCommands(client), []);
});

test("connector only invokes extraction inside explicit source requests", () => {
  const source = readFileSync(new URL("../connector.luau", import.meta.url), "utf8");
  const discovery = source.slice(source.indexOf("local function StartScriptDiscovery"), source.indexOf("local function GetScriptByDebugId"));
  assert.match(discovery, /game\.DescendantAdded:Connect/);
  assert.match(discovery, /game:QueryDescendants/);
  assert.doesNotMatch(discovery, /DecompileScriptSource|BuiltInDecompile|getscriptbytecode|GetScriptHash/);
  assert.match(source, /DecompileScriptSource\(scriptInstance, data\.decompilePolicy\)/);
  assert.match(source, /if DecompileBusy then/);
  assert.doesNotMatch(source, /DisableInitialScriptDecompMapping/);
});
