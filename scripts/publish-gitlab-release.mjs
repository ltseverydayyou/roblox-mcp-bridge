import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export async function publishFiles(options) {
  const { apiUrl, projectId, projectUrl, token, ref, tag, title, files, packageId, buildId, fetchImpl = fetch } = options;
  if (!token || !ref || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(tag) || !files.length) {
    throw new Error("A CI job token, source revision, release tag and build files are required.");
  }
  const project = `${apiUrl}/projects/${encodeURIComponent(projectId)}`;
  const releases = `${project}/releases`;
  const releaseUrl = `${releases}/${encodeURIComponent(tag)}`;
  const version = `${tag}-${ref.slice(0, 12)}-${buildId}`;
  const headers = { "JOB-TOKEN": token };
  async function request(url, method = "GET", body) {
    const response = await fetchImpl(url, {
      method,
      headers: { ...headers, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) {
      const error = new Error(`GitLab ${method} ${new URL(url).pathname} returned HTTP ${response.status}`);
      error.status = response.status;
      throw error;
    }
    const text = await response.text();
    return text ? JSON.parse(text) : null;
  }
  const uploads = [];
  for (const file of files) {
    const name = path.basename(file);
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) throw new Error("Invalid release filename.");
    const bytes = fs.readFileSync(file);
    if (!bytes.length) throw new Error(`The release file ${name} is empty.`);
    const hash = crypto.createHash("sha256").update(bytes).digest("hex");
    const metadata = { schema: 1, name, digest: `sha256:${hash}`, size: bytes.length };
    const entries = [
      [name, bytes],
      [`${name}.sha256`, Buffer.from(`${hash}  ${name}\n`)],
      [`${name}.json`, Buffer.from(`${JSON.stringify(metadata, null, 2)}\n`)],
    ];
    for (const [assetName, content] of entries) {
      const url = `${project}/packages/generic/${packageId}/${version}/${assetName}`;
      const response = await fetchImpl(url, {
        method: "PUT", headers, body: content, signal: AbortSignal.timeout(300_000),
      });
      if (!response.ok) throw new Error(`GitLab package upload for ${assetName} returned HTTP ${response.status}`);
      uploads.push({ name: assetName, url, direct_asset_path: `/${assetName}`, link_type: "package" });
    }
  }
  let release;
  try { release = await request(releaseUrl); }
  catch (error) {
    if (error.status !== 404) throw error;
    try {
      release = await request(releases, "POST", {
        tag_name: tag, ref, name: title,
        description: tag === "runtime-latest"
          ? "Rolling Android MCP source bundle. Downloads are verified with SHA-256 before installation."
          : "GitLab compatibility release. Includes verified Windows and Android manager downloads built by GitLab CI.",
      });
    } catch (error) {
      if (error.status !== 409) throw error;
      release = await request(releaseUrl);
    }
  }
  const oldLinks = release.assets?.links ?? [];
  for (const asset of uploads) {
    const old = oldLinks.find(link => link.name === asset.name);
    await request(`${releaseUrl}/assets/links${old ? `/${old.id}` : ""}`, old ? "PUT" : "POST", asset);
  }
  if (tag === "runtime-latest") {
    const names = new Set(uploads.map(asset => asset.name));
    for (const old of oldLinks) {
      if (old.name.startsWith("RobloxMcpRuntime-") && !names.has(old.name)) {
        await request(`${releaseUrl}/assets/links/${old.id}`, "DELETE");
      }
    }
  }
  return uploads.filter(asset => !/\.(json|sha256)$/.test(asset.name)).map(asset =>
    `${projectUrl}/-/releases/${tag}/downloads/${asset.name}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const channel = args.shift();
  const manifest = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const tag = channel === "runtime" ? "runtime-latest" : `v${manifest.version}`;
  if (!["windows", "android", "runtime"].includes(channel)) throw new Error("Use windows, android or runtime followed by build files.");
  const urls = await publishFiles({
    apiUrl: process.env.CI_API_V4_URL,
    projectId: process.env.CI_PROJECT_ID,
    projectUrl: process.env.CI_PROJECT_URL,
    token: process.env.CI_JOB_TOKEN,
    ref: process.env.CI_COMMIT_SHA,
    buildId: process.env.CI_JOB_ID,
    tag,
    title: channel === "runtime" ? "Latest Android MCP runtime" : `Roblox MCP Bridge ${tag}`,
    packageId: `roblox-mcp-${channel}`,
    files: args,
  });
  for (const url of urls) process.stdout.write(`Published ${url}\n`);
}
