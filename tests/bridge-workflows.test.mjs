import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "../dist/mcp-server.js";

const docsUrl = "https://raw.githubusercontent.com/ltseverydayyou/ltseverydayyou.github.io/main/scripts/executor-api-docs.json";

async function connect(t) {
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const server = createMcpServer();
  const client = new Client({ name: "bridge-workflows-test", version: "1.0.0" });
  t.after(async () => {
    await client.close();
    await server.close();
  });
  await server.connect(st);
  await client.connect(ct);
  return client;
}

test("executor docs read the repository index and return matching links", async (t) => {
  const sources = [
    { id: "first", name: "First Runner", kind: "executor", url: "https://first.example.com/docs" },
    { id: "my-standard", name: "My Standard", kind: "standard", url: "https://docs.example.com" },
  ];
  const fetch = t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, docsUrl);
    assert.equal(options.redirect, "error");
    return Response.json({ schemaVersion: 1, sources });
  });
  const client = await connect(t);
  const call = (args) => client.callTool({ name: "get-exploit-api", arguments: args });

  assert.deepEqual((await call({})).structuredContent.data.sources, sources);
  const filtered = (await call({ executor: "My_Standard" })).structuredContent.data;
  assert.equal(filtered.indexUrl, docsUrl);
  assert.deepEqual(filtered.sources, [sources[1]]);
  sources[1].url = "https://docs.example.com/new";
  assert.equal((await call({ executor: "my-standard" })).structuredContent.data.sources[0].url, sources[1].url);
  assert.deepEqual((await call({ executor: "missing" })).structuredContent.data.sources, []);

  sources[1].url = "http://docs.example.com";
  const invalid = await call({});
  assert.equal(invalid.structuredContent.data.code, "DOCS_INDEX_INVALID");
  assert.equal(invalid.isError, true);
  assert.equal(fetch.mock.callCount(), 5);
});

test("the tool guide names only tools in the advertised catalog", async (t) => {
  const client = await connect(t);
  const { tools } = await client.listTools();
  const names = new Set(tools.map(({ name }) => name));
  const call = (args) => client.callTool({ name: "get-tool-guide", arguments: args });
  const { topics } = (await call({})).structuredContent.data;
  assert.deepEqual(topics, ["connection", "files", "documentation", "screenshots"]);
  for (const topic of topics) {
    const { steps } = (await call({ topic })).structuredContent.data;
    assert.ok(steps.length > 0);
    for (const { tool } of steps) assert.ok(names.has(tool), tool);
  }
});

test("imported text is paginated and checked against its staged path and hash", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "roblox-mcp-workflows-"));
  const prev = process.env.ROBLOX_MCP_UPLOAD_DIR;
  process.env.ROBLOX_MCP_UPLOAD_DIR = join(root, "staging");
  t.after(async () => {
    if (prev === undefined) delete process.env.ROBLOX_MCP_UPLOAD_DIR;
    else process.env.ROBLOX_MCP_UPLOAD_DIR = prev;
    await rm(root, { recursive: true, force: true });
  });

  const content = "local count = 1\r\nlocal label = \"example\"\r\nreturn count";
  const download = "https://files.example.com/preview.luau";
  t.mock.method(globalThis, "fetch", async (url) => {
    assert.equal(url.href, download);
    return new Response(content, { headers: { "Content-Type": "text/plain" } });
  });

  const client = await connect(t);
  const imported = await client.callTool({
    name: "import-chatgpt-files",
    arguments: { files: [{ file_id: "preview-file", download_url: download, file_name: "preview.luau" }] },
  });
  const [{ localPath, sha256 }] = imported.structuredContent.data.files;
  assert.equal(sha256, createHash("sha256").update(content).digest("hex"));

  const call = (args = {}) => client.callTool({
    name: "read-imported-file",
    arguments: { localPath, sha256, ...args },
  });
  const read = await call({ startLine: 2, lineCount: 1 });
  assert.deepEqual(read.structuredContent.data.lines, [{ line: 2, text: 'local label = "example"', truncated: false }]);
  assert.equal(read.structuredContent.data.nextLine, 3);
  assert.equal((await call({ startLine: 3 })).structuredContent.data.nextLine, null);
  assert.equal((await call({ sha256: "a".repeat(64) })).structuredContent.data.code, "IMPORTED_FILE_CHANGED");

  const outside = join(root, "preview-0123456789.luau");
  await writeFile(outside, content);
  assert.equal((await call({ localPath: outside })).structuredContent.data.code, "INVALID_IMPORTED_FILE");
});
