import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildLoaderSnippet } from "../src/shared/connector-snippet.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const tool = name => process.env.JAVA_HOME ? path.join(process.env.JAVA_HOME, "bin", name + (process.platform === "win32" ? ".exe" : "")) : name;
const available = !spawnSync(tool("javac"), ["-version"], { stdio: "ignore" }).error;

test("Android renders GitHub's shared loader, keeps its custom port, and accepts the legacy loop", { skip: !available }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), "connector-loader-"));
  const source = readFileSync(path.join(root, "src/shared/connector-snippet.mjs"), "utf8");
  const fixture = path.join(dir, "snippet.mjs");
  const expected = path.join(dir, "expected.luau");
  const legacyFile = path.join(dir, "legacy.mjs");
  const harness = path.join(dir, "LoaderChecks.java");
  writeFileSync(fixture, source);
  writeFileSync(expected, buildLoaderSnippet("127.0.0.1:19000"));
  writeFileSync(legacyFile, 'export function buildLoaderSnippet() { return `getgenv().BridgeURL = "${loaderAddress}"\ngetgenv().MCP_AutoReconnect = true\nwhile getgenv().MCP_AutoReconnect do\nlocal source = game:HttpGet("http://" .. getgenv().BridgeURL .. "/script.luau")\ngetgenv().MCP_Loaded = false\npcall(loadstring(source))\ntask.wait(2)\nend`; }');
  writeFileSync(harness, String.raw`
package com.ltseverydayyou.robloxmcpmanager;
import java.nio.file.*;
import java.io.IOException;
public class LoaderChecks {
    static void require(boolean ok) { if (!ok) throw new AssertionError("loader mismatch"); }
    static void reject(String source, int port) throws Exception {
        try { ConnectorLoader.render(source, port); throw new AssertionError("invalid loader accepted"); }
        catch (IOException expected) {}
    }
    public static void main(String[] args) throws Exception {
        String source = Files.readString(Path.of(args[0]));
        require(ConnectorLoader.render(source, 19000).equals(Files.readString(Path.of(args[1]))));
        require(ConnectorLoader.render(source.replace("\r\n", "\n").replace("\n", "\r\n"), 19000).equals(Files.readString(Path.of(args[1]))));
        String old = Files.readString(Path.of(args[2]));
        String legacy = ConnectorLoader.render(old, 17777);
        require(legacy.startsWith("getgenv().BridgeURL = \"127.0.0.1:17777\""));
        require(legacy.contains("while getgenv().MCP_AutoReconnect do"));
        reject("<html>error</html>", 16384);
        reject(source.replace("$" + "{loaderAddress}", "$" + "{unknown}"), 16384);
        reject(source, 0);
        reject(source, 65536);
        reject("x".repeat(65537), 16384);
        reject(source.substring(0, source.indexOf("return " + (char)96) + 8), 16384);
        if (args.length > 3) require(ConnectorLoader.fetch(19000).startsWith("getgenv().BridgeURL = \"127.0.0.1:19000\""));
        System.out.println("9 loader checks passed");
    }
}
`);
  try {
    execFileSync(tool("javac"), ["-d", dir, path.join(root, "android-manager/app/src/main/java/com/ltseverydayyou/robloxmcpmanager/ConnectorLoader.java"), harness], { timeout: 15000 });
    const args = ["-cp", dir, "com.ltseverydayyou.robloxmcpmanager.LoaderChecks", fixture, expected, legacyFile];
    if (process.env.CONNECTOR_LOADER_LIVE === "1") args.push("live");
    assert.match(execFileSync(tool("java"), args, { encoding: "utf8", timeout: 25000 }), /9 loader checks passed/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
