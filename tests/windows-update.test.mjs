import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

test("Windows updater compares release metadata, preserves tampered targets and rolls back failed launches", { skip: process.platform !== "win32", timeout: 60000 }, () => {
  const output = execFileSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", fileURLToPath(new URL("./windows-update.test.ps1", import.meta.url))], { encoding: "utf8", timeout: 55000 });
  assert.match(output, /Windows update checks passed: 33/);
});

test("Luau runtime jobs, scopes, pagination and event lifecycles", { skip: !process.env.LUAU_CLI }, () => {
  const output = execFileSync(process.env.LUAU_CLI, [fileURLToPath(new URL("./agent-runtime.test.luau", import.meta.url))], { encoding: "utf8", timeout: 15000 });
  assert.match(output, /Agent runtime checks passed:/);
});
