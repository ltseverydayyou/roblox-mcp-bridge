import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { z } from "zod";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "../dist/mcp-server.js";
import { registerBridgeTool } from "../dist/tools/register.js";
import { sendAndWait } from "../dist/tools/factory.js";
import { withRequestContext } from "../dist/bridge/request-context.js";
import { registerClient, getClientById, getActiveClientId, setActiveClientId, unregisterClient, resetRegistry } from "../dist/bridge/handlers/shared/registry.js";
import { SendArbitraryDataToClient, GetResponseOfIdFromClient, handleRobloxResponse, cancelRequest, requestToClientId, resetPrimaryState, setInstanceRole, takeHttpCommands } from "../dist/bridge/handlers/shared/communication.js";
import { buildLoaderSnippet } from "../dist/shared/connector-snippet.mjs";
import { pageResults } from "../dist/tools/result-pages.js";
import { grepScripts } from "../dist/tools/impl/inspection/script-grep.js";

class Socket extends EventEmitter {
  readyState = 1;
  sent = [];
  onSend;
  send(text) { const message = JSON.parse(text); this.sent.push(message); this.onSend?.(message); }
}
function client(name, extra = {}) {
  return registerClient({ username: name, userId: 1, placeId: 2, jobId: name, sessionId: name, placeName: "Fixture", transport: "http", ...extra });
}
function tool(name, schema = z.object({})) {
  let definition;
  registerBridgeTool({ registerTool: (name, config, handler) => { definition = { config, handler }; } }, name, { inputSchema: schema }, async () => sendAndWait({ type: "get-game-info", data: {} }));
  return { ...definition, call: (input, extra = {}) => definition.handler(definition.config.inputSchema.parse(input), extra) };
}

test.beforeEach(() => { setInstanceRole("primary"); resetPrimaryState(); resetRegistry(); });
test.afterEach(() => { resetPrimaryState(); resetRegistry(); });

test("registration retains readiness and protocol metadata on the initial handshake", () => {
  const id = client("ready", { ready: false, connectorVersion: "2.6.0", protocolVersion: 2, supportedTools: ["get-connector-state"] });
  assert.equal(getClientById(id).ready, false);
  assert.equal(getClientById(id).protocolVersion, 2);
  assert.throws(() => SendArbitraryDataToClient("execute", {}, "not-ready", id), { code: "CONNECTOR_NOT_READY" });
  client("ready", { ready: true, supportedTools: ["get-connector-state"] });
  assert.throws(() => SendArbitraryDataToClient("run-script", {}, "unsupported", id), { code: "UNSUPPORTED_TOOL" });
  assert.equal(requestToClientId.size, 0);
});

test("agent selections are independent of dashboard selections and explicit requests", () => {
  const a = client("a"), b = client("b");
  setActiveClientId(a);
  withRequestContext({ agentId: "agent-b" }, () => setActiveClientId(b));
  assert.equal(getActiveClientId(), a);
  assert.equal(withRequestContext({ agentId: "agent-b" }, getActiveClientId), b);
  assert.equal(withRequestContext({ agentId: "agent-b", clientId: a }, getActiveClientId), a);
});

test("parallel explicit tool calls keep their own target and structured identity", async () => {
  const a = client("a"), b = client("b");
  const inspect = tool("get-game-info");
  const pa = inspect.call({ clientId: a, agentId: "alice" });
  const pb = inspect.call({ clientId: b, agentId: "bob" });
  setActiveClientId(b);
  for (const id of [b, a]) {
    const [command] = takeHttpCommands(getClientById(id)).map(JSON.parse);
    handleRobloxResponse({ id: command.id, output: "ok", data: { target: id } }, id);
  }
  const [ra, rb] = await Promise.all([pa, pb]);
  assert.equal(ra.structuredContent.clientId, a);
  assert.equal(rb.structuredContent.clientId, b);
  assert.equal(ra.structuredContent.sessionId, "a");
  assert.equal(ra.structuredContent.data.target, a);
  assert.equal(rb.structuredContent.data.target, b);
  assert.notEqual(ra.structuredContent.requestId, rb.structuredContent.requestId);
});

test("a disconnected selected client never retargets an agent to another connected game", async () => {
  const a = client("selected"), b = client("other");
  setActiveClientId(b);
  withRequestContext({ agentId: "alice" }, () => setActiveClientId(a));
  unregisterClient(a);
  const result = await tool("get-game-info").call({ agentId: "alice" });
  assert.equal(result.structuredContent.isError, true);
  assert.equal(result.structuredContent.data.code, "CLIENT_DISCONNECTED");
  assert.equal(getClientById(b).pendingHttpCommands.length, 0);
  assert.equal(withRequestContext({ agentId: "alice" }, getActiveClientId), a);
});

test("HTTP queue overload rejects the next request without discarding any queued commands", () => {
  const id = client("queue");
  for (let n = 0; n < 100; n++) SendArbitraryDataToClient("get-game-info", {}, `q${n}`, id);
  assert.throws(() => SendArbitraryDataToClient("get-game-info", {}, "overflow", id), { code: "QUEUE_FULL" });
  assert.equal(requestToClientId.size, 100);
  const commands = getClientById(id).pendingHttpCommands.map(JSON.parse);
  assert.equal(commands.length, 100);
  assert.equal(commands[0].id, "q0");
  assert.equal(commands[99].id, "q99");
});

test("fast WebSocket replies are retained and release the mutation lock before another send", async () => {
  const ws = new Socket();
  const id = client("instant", { transport: "ws", ws });
  ws.onSend = command => handleRobloxResponse({ id: command.id, output: "accepted" }, id);
  SendArbitraryDataToClient("execute", {}, "first", id);
  SendArbitraryDataToClient("execute", {}, "second", id);
  assert.equal(ws.sent.length, 2);
  assert.equal((await GetResponseOfIdFromClient("first", 100)).output, "accepted");
  assert.equal((await GetResponseOfIdFromClient("second", 100)).output, "accepted");
  assert.equal(requestToClientId.size, 0);
});

test("mutations wait per client while observations can proceed", () => {
  const id = client("serial");
  SendArbitraryDataToClient("execute", {}, "one", id);
  SendArbitraryDataToClient("execute", {}, "two", id);
  SendArbitraryDataToClient("get-game-info", {}, "read", id);
  assert.deepEqual(takeHttpCommands(getClientById(id)).map(text => JSON.parse(text).id), ["one", "read"]);
  handleRobloxResponse({ id: "one", output: "ok" }, id);
  assert.deepEqual(takeHttpCommands(getClientById(id)).map(text => JSON.parse(text).id), ["two"]);
});

test("disconnect fails every pending request without dispatching waiting mutations", async () => {
  const ws = new Socket();
  const id = client("disconnect", { transport: "ws", ws });
  SendArbitraryDataToClient("execute", {}, "one", id);
  SendArbitraryDataToClient("execute", {}, "two", id);
  const results = [GetResponseOfIdFromClient("one", 100), GetResponseOfIdFromClient("two", 100)];
  unregisterClient(id);
  assert.equal(ws.sent.length, 1);
  assert.deepEqual((await Promise.all(results)).map(r => r.code), ["CLIENT_DISCONNECTED", "CLIENT_DISCONNECTED"]);
  assert.equal(requestToClientId.size, 0);
});

test("abort removes only its waiting command and does not execute it after another request finishes", async () => {
  const id = client("cancel");
  SendArbitraryDataToClient("execute", {}, "one", id);
  SendArbitraryDataToClient("execute", {}, "two", id);
  const controller = new AbortController();
  const result = GetResponseOfIdFromClient("two", 1000, controller.signal);
  controller.abort();
  assert.equal((await result).code, "CANCELLED");
  handleRobloxResponse({ id: "one", output: "ok" }, id);
  assert.equal(getClientById(id).pendingHttpCommands.length, 0);
});

test("expired commands leave the queue and cannot execute on a later poll", async () => {
  const id = client("expired");
  SendArbitraryDataToClient("execute", { deadlineAt: Date.now() + 25 }, "expire", id);
  const response = await GetResponseOfIdFromClient("expire", 200);
  assert.equal(response.code, "REQUEST_EXPIRED");
  assert.equal(takeHttpCommands(getClientById(id)).length, 0);
  assert.equal(requestToClientId.size, 0);
});

test("responses from a different client cannot settle a pinned request", async () => {
  const a = client("a"), b = client("b");
  SendArbitraryDataToClient("get-game-info", {}, "secure", a);
  const result = GetResponseOfIdFromClient("secure", 200);
  handleRobloxResponse({ id: "secure", output: "wrong" }, b);
  assert.equal(requestToClientId.get("secure"), a);
  handleRobloxResponse({ id: "secure", output: "right" }, a);
  assert.equal((await result).output, "right");
});

test("duplicate request IDs fail without replacing the original lifecycle", () => {
  const id = client("duplicate");
  SendArbitraryDataToClient("execute", {}, "same", id);
  assert.throws(() => SendArbitraryDataToClient("execute", {}, "same", id), { code: "DUPLICATE_REQUEST" });
  assert.equal(getClientById(id).pendingHttpCommands.length, 1);
  assert.equal(requestToClientId.get("same"), id);
  cancelRequest("same");
});

test("SDK tool discovery exposes routing, required client selection, output schemas and annotations", async () => {
  const server = createMcpServer();
  const sdk = new Client({ name: "test", version: "1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await sdk.connect(clientTransport);
  try {
    const { tools } = await sdk.listTools();
    const select = tools.find(t => t.name === "set-active-client");
    assert.ok(select.inputSchema.required.includes("clientId"));
    const read = tools.find(t => t.name === "search-instances");
    assert.ok(read.inputSchema.properties.agentId);
    assert.ok(read.inputSchema.properties.clientId);
    assert.ok(read.outputSchema.properties.data);
    assert.equal(read.annotations.readOnlyHint, true);
    assert.equal(tools.find(t => t.name === "run-script").annotations.readOnlyHint, false);
    const a = client("alice"), b = client("bob");
    setActiveClientId(a);
    await sdk.callTool({ name: "set-active-client", arguments: { clientId: b, agentId: "bob" } });
    assert.equal(getActiveClientId(), a);
    const list = await sdk.callTool({ name: "list-clients", arguments: {} });
    assert.equal(list.structuredContent.data.clients.length, 2);
    assert.equal(list.structuredContent.clientId, undefined);
  } finally { await sdk.close(); await server.close(); }
});

test("the Windows loader export is byte-for-byte the shared current generator", () => {
  const output = execFileSync(process.execPath, ["scripts/export-loader.mjs", "--address", "localhost:17777"], { encoding: "utf8" });
  assert.equal(output.trimEnd(), buildLoaderSnippet("localhost:17777").trimEnd());
  assert.match(output, /MCP_AutoReconnect/);
});

test("Android runtime packages the agent module inside its existing dist allowlist", () => {
  assert.equal(readFileSync(new URL("../dist/agent-runtime.luau", import.meta.url), "utf8"), readFileSync(new URL("../agent-runtime.luau", import.meta.url), "utf8"));
  assert.doesNotMatch(readFileSync(new URL("../scripts/prepare-android-runtime-release.mjs", import.meta.url), "utf8"), /copyFileSync\([^;]*"agent-runtime.luau"/);
});

test("script search cursors paginate matching blocks and reject another agent or changed game session", () => {
  const id = client("grep");
  const options = { query: "target", literal: true, caseSensitive: true, limit: 2, contextLines: 0, maxMatchesPerScript: 3, maxResults: 20 };
  const scripts = Array.from({ length: 3 }, (_, n) => ({ source: "target one\ntarget two", path: `game.Script${n}`, debugId: String(n) }));
  const first = withRequestContext({ clientId: id, agentId: "alice" }, () => grepScripts(scripts, options));
  assert.equal(first.data.matches.length, 2);
  assert.equal(first.data.total, 6);
  assert.equal(first.data.hasMore, true);
  assert.throws(() => withRequestContext({ clientId: id, agentId: "bob" }, () => pageResults({ cursor: first.data.nextCursor })), { code: "CURSOR_OWNER_MISMATCH" });
  const second = withRequestContext({ clientId: id, agentId: "alice" }, () => grepScripts(scripts, { ...options, cursor: first.data.nextCursor }));
  assert.equal(second.data.matches[0].path, "game.Script1");
  getClientById(id).jobId = "teleport-job";
  assert.throws(() => withRequestContext({ clientId: id, agentId: "alice" }, () => pageResults({ cursor: second.data.nextCursor })), { code: "CURSOR_OWNER_MISMATCH" });
});
