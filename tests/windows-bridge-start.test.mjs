import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import test from "node:test";

test("Windows manager handles delayed starts, repeated clicks, cancellation, exits and occupied ports", {skip: process.platform !== "win32", timeout: 90000}, () => {
  const script = fileURLToPath(new URL("./windows-bridge-start.test.ps1", import.meta.url));
  const result = spawnSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script], {encoding: "utf8", timeout: 80000});
  assert.equal(result.status, 0, [result.stdout, result.stderr, result.error?.message].filter(Boolean).join("\n"));
});
