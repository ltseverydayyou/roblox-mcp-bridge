import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";

const project = "ltseverydayyou/roblox-mcp-bridge";
const digest = bytes => "sha256:" + crypto.createHash("sha256").update(bytes).digest("hex");

export async function publishFiles(options) {
  const { tag, title, description, files, fetchImpl = fetch } = options;
  const ref = options.ref || execFileSync("git", ["rev-parse","HEAD"], { encoding: "utf8" }).trim();
  if (!tag || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(tag) || !/^[0-9a-f]{40}$/i.test(ref) || !files?.length)
    throw new Error("Provide a tag, a source commit and build files.");
  const parts = new Map(), binaries = [];
  for (const file of files) {
    const name = path.basename(file);
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) || parts.has(name)) throw new Error("Invalid or duplicate filename.");
    const bytes = fs.readFileSync(file);
    if (!bytes.length) throw new Error("Cannot publish an empty file.");
    const metadata = { schema: 1, name, digest: digest(bytes), size: bytes.length };
    binaries.push(name);
    parts.set(name, bytes);
    parts.set(name + ".sha256", Buffer.from(metadata.digest.slice(7) + "  " + name + "\n"));
    parts.set(name + ".json", Buffer.from(JSON.stringify(metadata, null, 2) + "\n"));
  }
  const token = options.token ?? process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN ??
    execFileSync("gh", ["auth","token","--hostname","github.com"], { encoding: "utf8" }).trim();
  if (!token) throw new Error("GitHub authentication required.");
  const api = "https://api.github.com/repos/" + project;
  async function request(url, method = "GET", data, optional = false) {
    const headers = { Authorization: "Bearer " + token, Accept: "application/vnd.github+json" };
    const body = Buffer.isBuffer(data) ? data : JSON.stringify(data);
    if (body) headers["Content-Type"] = Buffer.isBuffer(data) ? "application/octet-stream" : "application/json";
    const response = await fetchImpl(url, { method, headers, body, redirect: "error" });
    if (optional && response.status === 404) return null;
    if (!response.ok) throw new Error(method + " " + url + " HTTP " + response.status);
    return response.json();
  }
  const releases = api + "/releases";
  let release = await request(releases + "/tags/" + tag, "GET", undefined, true);
  if (!release) {
    const drafts = await request(releases + "?per_page=100");
    release = drafts.find(r => r.tag_name === tag);
  }
  if (!release) {
    release = await request(releases, "POST", {
      tag_name: tag, name: title || tag, target_commitish: ref, body: description || "",
      draft: true, prerelease: tag === "runtime-latest"
    });
  } else if (tag !== "runtime-latest" && (release.draft ? release.target_commitish :
      (await request(api + "/commits/" + tag)).sha) !== ref) {
    throw new Error("Release targets another commit. Use a new version.");
  }
  const find = name => release.assets.find(a => a.name === name);
  for (const [name, bytes] of parts) {
    const old = find(name);
    if (old && (old.state !== "uploaded" || old.digest !== digest(bytes)))
      throw new Error("Refusing to overwrite " + name);
  }
  for (const [name, bytes] of parts) {
    if (find(name)) continue;
    const url = "https://uploads.github.com/repos/" + project + "/releases/" + release.id + "/assets?name=" + encodeURIComponent(name);
    const uploaded = await request(url, "POST", bytes);
    if (uploaded.state !== "uploaded" || uploaded.digest !== digest(bytes)) throw new Error("Checksum mismatch for " + name);
  }
  if (release.draft) await request(releases + "/" + release.id, "PATCH", { draft: false });
  return binaries.map(name => "https://github.com/" + project + "/releases/download/" + tag + "/" + name);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const channel = args.shift();
  const manifest = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const tag = channel === "runtime" ? "runtime-latest" : `v${manifest.version}`;
  if (!["windows", "android", "runtime"].includes(channel)) throw new Error("Use windows, android or runtime followed by build files.");
  const urls = await publishFiles({
    ref: process.env.GITHUB_SHA,
    tag,
    title: channel === "runtime" ? "Latest Android MCP runtime" : `Roblox MCP Bridge ${tag}`,
    files: args,
  });
  for (const url of urls) process.stdout.write(`Published ${url}\n`);
}
