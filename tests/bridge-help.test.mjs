import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "../dist/mcp-server.js";

const docUrl = "https://create.roblox.com/docs/studio/mcp";

async function connect(t) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createMcpServer();
  const client = new Client({ name: "bridge-help-tests", version: "1.0.0" });
  t.after(async () => {
    await client.close();
    await server.close();
  });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return client;
}

test("bridge status works before a Roblox client connects", async (t) => {
  const client = await connect(t);
  const { tools } = await client.listTools();
  const status = tools.find((tool) => tool.name === "get-bridge-status");
  assert.deepEqual(Object.keys(status.inputSchema.properties ?? {}), []);
  assert.equal(status.annotations.readOnlyHint, true);
  assert.match(client.getInstructions(), /get-bridge-status/);
  assert.doesNotMatch(client.getInstructions(), /execute-chatgpt-luau/);

  const result = await client.callTool({ name: "get-bridge-status" });
  const { data, requestId, clientId, isError } = result.structuredContent;
  assert.equal(isError, false);
  assert.equal(data.role, "primary");
  assert.equal(data.clientCount, 0);
  assert.ok(data.version);
  assert.ok(requestId);
  assert.equal(clientId, undefined);
});

test("reference search returns literal matching excerpts and their redirected source", async (t) => {
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url.href === docUrl) {
      return new Response(null, { status: 302, headers: { Location: "/docs/studio/mcp.md" } });
    }
    assert.equal(url.href, docUrl + ".md");
    return new Response([
      "ButtonXClick is unrelated.",
      "a".repeat(800) + " Button.Click opens a menu.",
      "BUTTON.CLICK closes a menu.",
    ].join("\n"));
  });
  const client = await connect(t);
  const search = await client.callTool({
    name: "fetch-roblox-api-reference",
    arguments: { url: docUrl, query: " Button.Click ", maxMatches: 1 },
  });
  const { data } = search.structuredContent;
  assert.equal(data.url, docUrl + ".md");
  assert.equal(data.query, "Button.Click");
  assert.equal(data.truncated, true);
  assert.equal(data.matches.length, 1);
  assert.equal(data.matches[0].line, 2);
  assert.match(data.matches[0].excerpt, /Button\.Click opens a menu/);
  assert.ok(data.matches[0].excerpt.length < 250);
  assert.doesNotMatch(search.content[0].text, /ButtonXClick/);

  const whole = await client.callTool({
    name: "fetch-roblox-api-reference",
    arguments: { url: docUrl },
  });
  assert.match(whole.content[0].text, /ButtonXClick is unrelated/);
});

test("reference downloads stop at the byte limit when the server omits Content-Length", async (t) => {
  let pulls = 0;
  t.mock.method(globalThis, "fetch", async (_url, { signal }) => new Response(new ReadableStream({
    start(stream) {
      signal.addEventListener("abort", () => stream.error(signal.reason), { once: true });
    },
    pull(stream) {
      pulls += 1;
      if (pulls > 5) stream.close();
      else stream.enqueue(new Uint8Array(768));
    },
  })));
  const client = await connect(t);
  const result = await client.callTool({
    name: "fetch-roblox-api-reference",
    arguments: { url: docUrl, maxDownloadBytes: 1024 },
  });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /exceeded maxDownloadBytes=1024/);
  assert.ok(pulls < 5);
});

test("reference fetch timeouts include reading the body", async (t) => {
  t.mock.method(globalThis, "fetch", async (_url, { signal }) => new Response(new ReadableStream({
    start(stream) {
      signal.addEventListener("abort", () => stream.error(signal.reason), { once: true });
    },
  })));
  const client = await connect(t);
  const result = await client.callTool({
    name: "fetch-roblox-api-reference",
    arguments: { url: docUrl, timeoutMs: 1000 },
  });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /timed out after 1000 ms/);
});
