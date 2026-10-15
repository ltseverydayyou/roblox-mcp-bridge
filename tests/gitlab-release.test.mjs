import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { publishFiles } from "../scripts/publish-gitlab-release.mjs";

function fixture(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gitlab-release-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "RobloxMcpManager-v2.6.1.exe");
  const bytes = Buffer.from("MZ verified manager fixture");
  fs.writeFileSync(file, bytes);
  const calls = [];
  const old = options.old ?? [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, ...init });
    if (url.includes("/packages/generic/")) return new Response("", { status: options.uploadStatus ?? 201 });
    if (init.method === "GET") {
      return options.exists
        ? Response.json({ assets: { links: old } })
        : Response.json({}, { status: 404 });
    }
    if (init.method === "POST" && url.endsWith("/releases")) return Response.json({ assets: { links: old } });
    if (init.method === "DELETE") return new Response(null, { status: 204 });
    return Response.json({ id: 17 });
  };
  return {
    bytes, file, calls,
    args: {
      apiUrl: "https://gitlab.com/api/v4", projectId: "87649006",
      projectUrl: "https://gitlab.com/ltseverydayyou/roblox-mcp-bridge",
      token: "fixture-token", ref: "a".repeat(40), tag: "v2.6.1", title: "v2.6.1",
      packageId: "roblox-mcp-windows", buildId: "1234", files: [file], fetchImpl,
    },
  };
}

test("GitLab publishing uploads exact bytes and matching hash/size metadata before creating release links", async t => {
  const f = fixture(t);
  const urls = await publishFiles(f.args);
  assert.deepEqual(urls, ["https://gitlab.com/ltseverydayyou/roblox-mcp-bridge/-/releases/v2.6.1/downloads/RobloxMcpManager-v2.6.1.exe"]);
  const uploads = f.calls.filter(call => call.url.includes("/packages/generic/"));
  assert.equal(uploads.length, 3);
  assert.deepEqual(uploads[0].body, f.bytes);
  assert.match(uploads[0].url, /\/v2\.6\.1-aaaaaaaaaaaa-1234\/RobloxMcpManager-v2\.6\.1\.exe$/);
  const hash = crypto.createHash("sha256").update(f.bytes).digest("hex");
  assert.equal(uploads[1].body.toString(), `${hash}  ${path.basename(f.file)}\n`);
  assert.deepEqual(JSON.parse(uploads[2].body), { schema: 1, name: path.basename(f.file), digest: `sha256:${hash}`, size: f.bytes.length });
  const links = f.calls.filter(call => call.url.endsWith("/assets/links"));
  assert.equal(links.length, 3);
  for (const call of links) {
    const link = JSON.parse(call.body);
    assert.equal(link.direct_asset_path, `/${link.name}`);
    assert.equal(link.link_type, "package");
    assert.equal(call.headers["JOB-TOKEN"], "fixture-token");
  }
  assert.ok(f.calls.indexOf(links[0]) > f.calls.indexOf(uploads[2]));
  const release = f.calls.find(call => call.method === "POST" && call.url.endsWith("/releases"));
  assert.equal(JSON.parse(release.body).ref, "a".repeat(40));
});

test("a retry updates existing links without recreating the release", async t => {
  const f = fixture(t, { exists: true, old: [{ id: 91, name: "RobloxMcpManager-v2.6.1.exe" }] });
  await publishFiles(f.args);
  assert.ok(f.calls.some(call => call.method === "PUT" && call.url.endsWith("/assets/links/91")));
  assert.ok(!f.calls.some(call => call.method === "POST" && call.url.endsWith("/releases")));
});

test("rolling runtime links are removed only after replacement links are ready", async t => {
  const f = fixture(t, { exists: true, old: [
    { id: 81, name: "RobloxMcpRuntime-v2.6.0-bbbbbbbbbbbb.zip" },
    { id: 82, name: "RobloxMcpRuntime-v2.6.0-bbbbbbbbbbbb.zip.json" },
    { id: 83, name: "unrelated-asset" },
  ] });
  f.args.tag = "runtime-latest";
  await publishFiles(f.args);
  const deletes = f.calls.filter(call => call.method === "DELETE");
  assert.equal(deletes.length, 2);
  assert.ok(deletes.every(call => !call.url.endsWith("/83")));
  const lastLink = f.calls.findLastIndex(call => call.url.endsWith("/assets/links"));
  assert.ok(f.calls.indexOf(deletes[0]) > lastLink);
});

test("a failed upload cannot create or modify a release", async t => {
  const f = fixture(t, { uploadStatus: 403 });
  await assert.rejects(publishFiles(f.args), /HTTP 403/);
  assert.equal(f.calls.length, 1);
  assert.ok(f.calls.every(call => call.url.includes("/packages/generic/")));
});

test("publishing rejects empty files and missing credentials", async t => {
  const f = fixture(t);
  await assert.rejects(publishFiles({ ...f.args, token: "" }), /CI job token/);
  fs.writeFileSync(f.file, "");
  await assert.rejects(publishFiles(f.args), /empty/);
  assert.equal(f.calls.length, 0);
});
