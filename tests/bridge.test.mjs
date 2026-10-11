import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import test from "node:test";

import {
  SendArbitraryDataToClient,
  resetPrimaryState,
  setInstanceRole,
} from "../dist/bridge/handlers/shared/communication.js";
import {
  getClientById,
  getActiveClientId,
  registerClient,
  resetRegistry,
  setActiveClientId,
} from "../dist/bridge/handlers/shared/registry.js";
import { HttpBodyTooLargeError, readBody } from "../dist/http/body.js";
import { WS as registerRelaySocket } from "../dist/http/routes/mcp-relay.js";
import {
  downloadOpenAIFile,
  getChatGptUploadDirectory,
  sanitizeUploadedFileName,
  stageChatGptTextFile,
  validateChatGptDownloadUrl,
} from "../dist/files/chatgpt-file.js";
import {
  decodeChatGptLuauSource,
  isChatGptSandboxPathOnly,
  normalizeChatGptLuauSource,
} from "../dist/tools/impl/files/execute-chatgpt-luau.js";
import { compareVersions } from "../dist/update/checker.js";
import { SERVER_VERSION } from "../dist/version.js";
import {
  clearScriptSourceIndex,
  getScriptSourceIndex,
  upsertScriptSources,
} from "../dist/bridge/handlers/shared/script-source-store.js";

class FakeWebSocket extends EventEmitter {
  sent = [];

  send(message) {
    this.sent.push(JSON.parse(String(message)));
  }
}

function registerHttpClient(username) {
  return registerClient({
    username,
    userId: 1,
    placeId: 2,
    jobId: `job-${username}`,
    placeName: "Test Place",
    sessionId: `session-${username}`,
    transport: "http",
  });
}

test.beforeEach(() => {
  setInstanceRole("primary");
  resetPrimaryState();
  resetRegistry();
});

test("update version comparison handles upgrades and prereleases", () => {
  assert.equal(compareVersions("2.3.0", "2.4.0"), -1);
  assert.equal(compareVersions("2.3.0", "2.3.0"), 0);
  assert.equal(compareVersions("2.4.0", "2.3.0"), 1);
  assert.equal(compareVersions("2.3.0-beta.1", "2.3.0"), -1);
  assert.equal(compareVersions("2.3.0-beta.10", "2.3.0-beta.2"), 1);
  assert.equal(compareVersions("2.3.0+build.5", "2.3.0+build.9"), 0);
  assert.equal(compareVersions("2.3.0-1", "2.3.0-alpha"), -1);
});

test("server and package versions stay synchronized", () => {
  const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(SERVER_VERSION, manifest.version);
});

test("metadata-only scripts preserve hierarchy without counting as mapped source", () => {
  const identity = { clientId: "metadata-client", placeId: 2, jobId: "metadata-job" };
  clearScriptSourceIndex(identity.clientId);
  upsertScriptSources(identity, {
    processedSources: 1,
    skippedSources: 1,
    sourcesToMap: 1,
    scripts: [{
      debugId: "metadata-script",
      path: "Players.Player.PlayerGui.MainUI.Initiator",
      className: "LocalScript",
      sourceAvailable: false,
      sourceError: "Unable to get script bytecode.",
    }],
  });

  const index = getScriptSourceIndex(identity);
  assert.equal(index.mappedSources, 0);
  assert.equal(index.scripts.length, 1);
  assert.equal(index.scripts[0].sourceAvailable, false);
  assert.equal(index.scripts[0].source, "");
  assert.equal(index.scripts[0].className, "LocalScript");
  clearScriptSourceIndex(identity.clientId);
});

test("the MCP updater only requires the documented Node.js runtime", () => {
  const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.match(manifest.scripts.update, /^node\s/);
  assert.doesNotMatch(manifest.scripts.update, /^bun\s/);
});

test("the connector publishes script hierarchy metadata before source mapping", () => {
  const connector = readFileSync(new URL("../connector.luau", import.meta.url), "utf8");
  assert.match(connector, /function UploadScriptMetadata/);
  assert.match(connector, /local QueueScriptForMapping/);
  assert.match(connector, /QueueScriptForMapping = function/);
  assert.doesNotMatch(connector, /local function QueueScriptForMapping/);
  assert.match(connector, /function uploadWithRetry/);
  assert.match(connector, /sourceAvailable = false/);
  assert.match(connector, /className = script\.ClassName/);
  assert.match(connector, /UploadScriptMetadata\(clientId, VisibleScripts\)/);
  assert.match(connector, /ReconcileScriptHierarchyMetadata = function/);
  assert.match(connector, /task\.delay\(0\.5, ReconcileScriptHierarchyMetadata/);
  assert.match(connector, /if IsCandidateScriptForMapping\(script\) then\s+QueueScriptForMapping\(script\)/);
  assert.match(connector, /if not source and not preventBuiltinFallback then\s+local builtinSource, builtinLatencyMs = TryBuiltInDecompile\(script\)/);
  assert.match(connector, /source = normalizedSource or builtinSource/);
  assert.doesNotMatch(connector, /local ScriptsToMap = \{\}/);
  assert.match(connector, /task\.defer\(MappedSourceLimiter\.QueueOperation, MappedSourceLimiter, script\)/);
  assert.match(connector, /ScriptMappingRetryCountByDebugId/);
  assert.match(connector, /QueueScriptForMapping\(script\)/);
});

test("metadata reconciliation cannot downgrade a mapped source or replace its source error", () => {
  const identity = { clientId: "reconcile-client", placeId: 2, jobId: "reconcile-job" };
  clearScriptSourceIndex(identity.clientId);
  upsertScriptSources(identity, {
    scripts: [{
      debugId: "hybrid-script",
      path: "Players.Player.PlayerGui.MainUI.Initiator",
      className: "LocalScript",
      source: "print('mapped')",
      sourceAvailable: true,
    }],
  });
  upsertScriptSources(identity, {
    scripts: [{
      debugId: "hybrid-script",
      path: "Players.Player.PlayerGui.MainUI.Initiator",
      className: "LocalScript",
      sourceAvailable: false,
      sourceError: "Source mapping pending.",
    }],
  });

  const script = getScriptSourceIndex(identity).scripts[0];
  assert.equal(script.sourceAvailable, true);
  assert.equal(script.source, "print('mapped')");
  assert.equal(script.sourceError, undefined);
  clearScriptSourceIndex(identity.clientId);
});

test("metadata reconciliation preserves a specific decompile failure", () => {
  const identity = { clientId: "failed-source-client", placeId: 2, jobId: "failed-source-job" };
  clearScriptSourceIndex(identity.clientId);
  upsertScriptSources(identity, {
    scripts: [{
      debugId: "failed-script",
      path: "Players.Player.PlayerScripts.Client",
      className: "LocalScript",
      sourceAvailable: false,
      sourceError: "HTTP 503: decompiler provider is starting",
    }],
  });
  upsertScriptSources(identity, {
    scripts: [{
      debugId: "failed-script",
      path: "Players.Player.PlayerScripts.Client",
      className: "LocalScript",
      sourceAvailable: false,
      sourceError: "Source is unavailable in the current client context.",
    }],
  });

  const script = getScriptSourceIndex(identity).scripts[0];
  assert.equal(script.sourceAvailable, false);
  assert.equal(script.sourceError, "HTTP 503: decompiler provider is starting");
  clearScriptSourceIndex(identity.clientId);
});

test("dashboard assets disable browser caching during local development", () => {
  const dashboardJsRoute = readFileSync(new URL("../src/http/routes/(dashboard)/dashboard.js.ts", import.meta.url), "utf8");
  const dashboardCssRoute = readFileSync(new URL("../src/http/routes/(dashboard)/dashboard.css.ts", import.meta.url), "utf8");
  const dashboardJs = readFileSync(new URL("../src/http/assets/dashboard/dashboard.js", import.meta.url), "utf8");
  assert.match(dashboardJsRoute, /"Cache-Control": "no-store"/);
  assert.match(dashboardCssRoute, /"Cache-Control": "no-store"/);
  assert.match(dashboardJs, /previous\.sourceAvailable !== script\.sourceAvailable/);
  assert.match(dashboardJs, /previous\.updatedAt !== script\.updatedAt/);
});

test("dashboard preferences are persisted and applied to MCP tool defaults", () => {
  const dashboardHtml = readFileSync(new URL("../src/http/assets/dashboard/index.html", import.meta.url), "utf8");
  const dashboardJs = readFileSync(new URL("../src/http/assets/dashboard/dashboard.js", import.meta.url), "utf8");
  const dashboardCss = readFileSync(new URL("../src/http/assets/dashboard/dashboard.css", import.meta.url), "utf8");
  assert.match(dashboardHtml, /id="settingsAccentColor"/);
  assert.match(dashboardHtml, /id="settingsStatusRefresh"/);
  assert.match(dashboardHtml, /id="settingsMaxOutputChars"/);
  assert.match(dashboardHtml, /id="settingsRememberClient"/);
  assert.match(dashboardJs, /roblox-mcp-dashboard-preferences/);
  assert.match(dashboardJs, /payload\.maxOutputChars = dashboardPreferences\.maxOutputChars/);
  assert.match(dashboardJs, /setInterval\(updateStatus, dashboardPreferences\.statusRefreshMs\)/);
  assert.match(dashboardJs, /showView\(dashboardPreferences\.defaultClientView\)/);
  assert.match(dashboardCss, /body\.dashboard-density-compact/);
  assert.match(dashboardCss, /body\.dashboard-motion-off/);
  assert.match(dashboardCss, /--accent-contrast/);
  assert.match(dashboardCss, /\.settings-save-btn[\s\S]*?background: var\(--blue\)/);
  assert.match(dashboardCss, /\.sidebar-item--active \{ background: var\(--blue-dim\); color: var\(--blue\)/);
  assert.match(dashboardHtml, /dashboard-appearance-card/);
  assert.match(dashboardJs, /Manager appearance saved/);
});

test("the Windows manager uses the dashboard WebView UI and verified native update paths", () => {
  const host = readFileSync(new URL("../scripts/windows-manager/ManagerHost.cs", import.meta.url), "utf8");
  const managerHtml = readFileSync(new URL("../scripts/windows-manager/manager.html", import.meta.url), "utf8");
  const launcher = readFileSync(new URL("../scripts/create-windows-launcher.ps1", import.meta.url), "utf8");

  assert.match(host, /pull --ff-only/);
  assert.match(host, /install-harnesses\.mjs/);
  assert.match(host, /--update --yes --plain --server-root/);
  assert.match(host, /ReloadBridgeAsync/);
  assert.match(host, /StopBridgeAsync/);
  assert.match(host, /Get-NetTCPConnection/);
  assert.match(host, /CheckManagerUpdateAsync/);
  assert.match(host, /case "ready":[\s\S]*?_ = CheckManagerUpdateAsync\(\);[\s\S]*?_ = CheckSourceAsync\(true\);/);
  assert.match(host, /InstallManagerUpdateAsync/);
  assert.match(host, /ManagerRelease managerRelease/);
  assert.match(host, /sameVersionAssetRefresh/);
  assert.match(host, /\["managerVersion"\]="v" \+ GetInstalledVersion\(\)/);
  assert.match(host, /\["mcpVersion"\]=version/);
  assert.doesNotMatch(host, /Path\.Combine\(GetConfig\("repository"\), "package\.json"\)/);
  assert.match(host, /LastIndexOf\("-v", StringComparison\.OrdinalIgnoreCase\)/);
  assert.match(host, /RequestCacheLevel\.NoCacheNoStore/);
  assert.match(host, /CheckManagerUpdateFromPublicRelease/);
  assert.match(host, /FetchManagerRelease/);
  assert.match(host, /releases\?per_page=30/);
  assert.match(host, /DownloadManagerSha256/);
  assert.match(host, /assetUrl \+ "\.sha256"/);
  assert.match(host, /manager_check=/);
  assert.match(host, /CacheControl.*no-cache, no-store, max-age=0/s);
  assert.match(host, /Sha256File\(staged\)/);
  assert.match(host, /stream.ReadByte\(\) != 0x4D/);
  assert.match(host, /ROBLOX_MCP_MANAGER_PARENT_PID/);
  assert.match(host, /Windows\.UI\.Notifications\.ToastNotificationManager/);
  assert.match(host, /GetForegroundWindow/);
  assert.match(host, /CheckSourceAsync\(true\)/);
  assert.match(host, /Interval = 5 \* 60 \* 1000/);
  assert.match(host, /Interval = 15 \* 60 \* 1000/);
  assert.match(host, /RedirectStandardOutput=true/);
  assert.match(host, /RedirectStandardError=true/);
  assert.match(host, /InstallTunnelClientAsync/);
  assert.match(host, /GetTunnelProfileDirectory/);
  assert.match(host, /GetTunnelProfilePath/);
  assert.match(host, /ApplyTunnelProfileAsync/);
  assert.match(host, /run --profile-dir/);
  assert.match(host, /TunnelProfileDirectory/);
  assert.match(host, /InstallNodeAsync/);
  assert.match(host, /ProtectedData\.Protect/);
  assert.match(host, /ProtectedData\.Unprotect/);
  assert.match(host, /runtimeApiKeyProtected/);
  assert.match(host, /saveRuntimeApiKey/);
  assert.match(host, /CaptureAndPersistRuntimeApiKey/);
  assert.match(host, /SpecialFolder\.UserProfile\), "roblox-mcp-bridge"/);
  assert.doesNotMatch(host, /SpecialFolder\.MyDocuments\), "GitHub", "roblox-mcp-bridge"/);
  assert.match(host, /SaveConfigValuesFromMessage\(msg\); _ = InstallRepairAsync\(\)/);
  assert.match(host, /OpenJS\.NodeJS\.LTS/);
  assert.match(host, /NodeMajorVersion/);
  assert.match(host, /--yes --plain --no-manager --server-root/);
  assert.match(host, /--antigravity-config/);
  assert.match(host, /--harness antigravity/);
  assert.match(host, /--configure-harness antigravity/);
  assert.match(host, /ApplyAntigravityConfigAsync/);
  assert.match(host, /antigravityConfig/);
  assert.doesNotMatch(host, /Run\("npm\.cmd", "install --ignore-scripts"/);
  assert.match(host, /RestartAsAdministrator/);
  assert.match(host, /winget\.exe/);

  assert.match(managerHtml, /href="dashboard\.css"/);
  assert.match(managerHtml, /class="topbar"/);
  assert.match(managerHtml, /class="sidebar"/);
  assert.match(managerHtml, /dashboard-density-compact/);
  assert.match(managerHtml, /id="sourceProgress"/);
  assert.match(managerHtml, /const mcpVersion=m\.mcpVersion\|\|m\.version\|\|'-'/);
  assert.match(managerHtml, /const managerVersion=m\.managerVersion\|\|'v-'/);
  assert.match(managerHtml, /\$\('topVersion'\)\.textContent=managerVersion/);
  assert.match(managerHtml, /id="appearanceDensity"/);
  assert.match(managerHtml, /id="appearanceMotion"/);
  assert.match(managerHtml, /Manager appearance/);
  assert.match(managerHtml, /accentContrast/);
  assert.match(managerHtml, /previewAppearance/);
  assert.match(managerHtml, /id="tunnelOutput"/);
  assert.match(managerHtml, /data-action="installNode"/);
  assert.match(managerHtml, /id="saveRuntimeKey"/);
  assert.match(managerHtml, /Save runtime API key for next usage/);
  assert.match(managerHtml, /saveRuntimeApiKey/);
  assert.match(managerHtml, /managerConfigPayload/);
  assert.match(managerHtml, /action==='startTunnel'\|\|action==='configureTunnel'\|\|action==='installEverything'/);
  assert.match(managerHtml, /send\(action,managerConfigPayload\(\)\)/);
  assert.match(managerHtml, /Install \/ update Node\.js/);
  assert.match(managerHtml, /id="antigravityConfig"/);
  assert.match(managerHtml, /data-action="browseAntigravityConfig"/);
  assert.match(managerHtml, /data-action="installTunnelClient"/);
  assert.match(managerHtml, /data-action="restartAdmin"/);

  assert.match(launcher, /Microsoft\.Web\.WebView2\.Core\.dll/);
  assert.match(launcher, /Microsoft\.Web\.WebView2\.WinForms\.dll/);
  assert.match(launcher, /WebView2Loader\.dll/);
  assert.match(launcher, /manager\.html/);
  assert.match(launcher, /dashboard\.css/);
  assert.match(launcher, /ROBLOX_MCP_MANAGER_EXE/);
  assert.match(launcher, /ROBLOX_MCP_MANAGER_VERSION/);
  assert.match(launcher, /ROBLOX_MCP_MANAGER_PARENT_PID/);
  assert.match(launcher, /CleanupOldRuntimes\(runtimeRoot, runtime\)/);
  assert.match(launcher, /Process\.GetProcessesByName\("RobloxMcpManager\.Host"\)/);
  assert.match(launcher, /Directory\.GetDirectories\(runtimeRoot, "v\*", SearchOption\.TopDirectoryOnly\)/);
  assert.match(launcher, /Directory\.Delete\(full, true\)/);
  assert.match(launcher, /\/target:winexe/);
  assert.doesNotMatch(launcher, /PowerShell\.Create\(\)/);

  const releaseBuilder = readFileSync(new URL("../scripts/build-manager-release.ps1", import.meta.url), "utf8");
  assert.match(releaseBuilder, /RobloxMcpManager-v\$version\.exe/);
  assert.match(releaseBuilder, /Get-FileHash.*SHA256/);
  assert.match(releaseBuilder, /\.sha256/);
});

test("the ChatGPT tunnel setup uses one explicit profile directory and verifies its YAML", () => {
  const setup = readFileSync(new URL("../scripts/setup-chatgpt-tunnel.ps1", import.meta.url), "utf8");
  assert.match(setup, /\[string\]\$TunnelProfileDirectory/);
  assert.match(setup, /"--profile-dir", \(Get-TunnelProfileDirectory\)/);
  assert.match(setup, /Get-TunnelProfileFile -Name \$ProfileName/);
  assert.match(setup, /expected profile was not created/);
  assert.match(setup, /\$mcpCommand = 'node "/);
  assert.match(setup, /Arguments = @\("doctor", "--profile-dir"/);
  assert.match(setup, /Arguments = @\("run", "--profile-dir"/);
});

test("the tunnel installer selects the exact release-tagged Windows client asset", () => {
  const installer = readFileSync(new URL("../scripts/install-tunnel-client.ps1", import.meta.url), "utf8");
  assert.match(installer, /tunnel-client-\$\(\$release\.tag_name\)-windows-\$targetArchitecture\.zip/);
  assert.doesNotMatch(installer, /\^tunnel-client-\.\*-windows-/);
  assert.match(installer, /SHA256SUMS\.txt/);
});

test("the Node updater bypasses broken global npm shims before trying pnpm", () => {
  const updater = readFileSync(new URL("../scripts/install-harnesses.mjs", import.meta.url), "utf8");
  assert.match(updater, /npm-cli\.js/);
  assert.match(updater, /commandExists\("bun"\).*bundledNpmCli.*commandExists\("npm"\).*commandExists\("pnpm"\)/s);
  assert.match(updater, /getArgValue\("--antigravity-config"\)/);
  assert.match(updater, /process\.platform === "win32" \? process\.execPath : "node"/);
  assert.match(updater, /getArgValue\("--configure-harness"\)/);
  assert.match(updater, /getArgValue\("--harness"\)/);
  assert.match(updater, /configureRequestedHarnesses/);
  assert.match(updater, /ROBLOX_MCP_ANTIGRAVITY_CONFIG/);
});

test("implicit routing sends a command to exactly one client", () => {
  const firstId = registerHttpClient("first");
  const secondId = registerHttpClient("second");

  const requestId = SendArbitraryDataToClient("execute", { source: "return 1" });
  assert.equal(typeof requestId, "string");

  const firstCount = getClientById(firstId)?.pendingHttpCommands.length ?? 0;
  const secondCount = getClientById(secondId)?.pendingHttpCommands.length ?? 0;
  assert.equal(firstCount + secondCount, 1);
});

test("an active client receives the command exclusively", () => {
  const firstId = registerHttpClient("first");
  const secondId = registerHttpClient("second");
  setActiveClientId(firstId);

  SendArbitraryDataToClient("execute", { source: "return 1" }, undefined, firstId);

  assert.equal(getClientById(firstId)?.pendingHttpCommands.length, 1);
  assert.equal(getClientById(secondId)?.pendingHttpCommands.length, 0);
});

test("a relay validates its selection without changing the primary selection", () => {
  const primarySelection = registerHttpClient("primary-selection");
  const relaySelection = registerHttpClient("relay-selection");
  setActiveClientId(primarySelection);

  const relay = new FakeWebSocket();
  registerRelaySocket(relay);
  relay.emit(
    "message",
    Buffer.from(
      JSON.stringify({
        id: "selection-request",
        type: "set-active-client",
        targetClientId: relaySelection,
      })
    )
  );

  assert.equal(getActiveClientId(), primarySelection);
  assert.equal(relay.sent.at(-1)?.clientId, relaySelection);
  relay.emit("close");
});

test("request bodies are rejected once they exceed the configured bound", async () => {
  const request = Readable.from([Buffer.from("1234"), Buffer.from("5678")]);

  await assert.rejects(
    readBody(request, 6),
    (error) => error instanceof HttpBodyTooLargeError && error.statusCode === 413
  );
});

test("request bodies preserve UTF-8 content within the bound", async () => {
  const expected = JSON.stringify({ message: "hello Мир" });
  const request = Readable.from([Buffer.from(expected, "utf8")]);
  assert.equal(await readBody(request, 1024), expected);
});

test("ChatGPT file URLs require public HTTPS destinations", () => {
  assert.equal(
    validateChatGptDownloadUrl("https://files.openai.com/download/file_123").protocol,
    "https:"
  );
  assert.throws(
    () => validateChatGptDownloadUrl("http://files.openai.com/file"),
    /must use HTTPS/
  );
  assert.throws(
    () => validateChatGptDownloadUrl("https://127.0.0.1/private"),
    /local or private/
  );
  assert.throws(
    () => validateChatGptDownloadUrl("https://192.168.1.10/private"),
    /local or private/
  );
});

test("ChatGPT filenames cannot escape the staging directory", () => {
  assert.equal(sanitizeUploadedFileName("../../payload.luau", "file_123"), "payload.luau");
  assert.equal(sanitizeUploadedFileName("bad:name?.lua", "file_123"), "bad_name_.lua");
});

test("inline ChatGPT Luau is staged and read from a real MCP-host file", async () => {
  const uploadDir = await fs.mkdtemp(path.join(os.tmpdir(), "roblox-mcp-chatgpt-test-"));
  const previous = process.env.ROBLOX_MCP_UPLOAD_DIR;
  process.env.ROBLOX_MCP_UPLOAD_DIR = uploadDir;
  const source = 'print("Hello from the staged ChatGPT file!")\n';

  try {
    const staged = await stageChatGptTextFile("print_test.luau", source, 1024);
    assert.equal(path.dirname(staged.localPath), uploadDir);
    assert.match(path.basename(staged.localPath), /^print_test-[a-f0-9]{10}\.luau$/);
    assert.equal(await fs.readFile(staged.localPath, "utf8"), source);
    assert.equal(staged.size, Buffer.byteLength(source));
  } finally {
    if (previous === undefined) delete process.env.ROBLOX_MCP_UPLOAD_DIR;
    else process.env.ROBLOX_MCP_UPLOAD_DIR = previous;
    await fs.rm(uploadDir, { recursive: true, force: true });
  }
});

test("Android staging falls back to the writable app home instead of /tmp", async () => {
  const androidHome = await fs.mkdtemp(path.join(os.tmpdir(), "roblox-mcp-android-home-"));
  const previous = {
    upload: process.env.ROBLOX_MCP_UPLOAD_DIR,
    tmpdir: process.env.TMPDIR,
    home: process.env.HOME,
    androidData: process.env.ANDROID_DATA,
  };
  delete process.env.ROBLOX_MCP_UPLOAD_DIR;
  delete process.env.TMPDIR;
  process.env.HOME = androidHome;
  process.env.ANDROID_DATA = "/data";

  try {
    assert.equal(
      getChatGptUploadDirectory(),
      path.join(androidHome, "roblox-mcp-bridge", "chatgpt-files")
    );
  } finally {
    for (const [key, value] of Object.entries({
      ROBLOX_MCP_UPLOAD_DIR: previous.upload,
      TMPDIR: previous.tmpdir,
      HOME: previous.home,
      ANDROID_DATA: previous.androidData,
    })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await fs.rm(androidHome, { recursive: true, force: true });
  }
});

test("ChatGPT Luau attachments are normalized for executor transport", () => {
  assert.equal(
    normalizeChatGptLuauSource("\uFEFFlocal value = 1\r\nprint(value)\r"),
    "local value = 1\nprint(value)\n"
  );
  assert.equal(normalizeChatGptLuauSource("print('already normalized')\n"), "print('already normalized')\n");
});

test("ChatGPT Luau attachments accept common Windows text encodings", () => {
  const utf16leBody = Buffer.from("print('utf16')\r\n", "utf16le");
  const utf16le = Buffer.concat([Buffer.from([0xff, 0xfe]), utf16leBody]);
  assert.deepEqual(decodeChatGptLuauSource(utf16le), {
    source: "print('utf16')\r\n",
    encoding: "utf-16le",
  });

  const utf16beBody = Buffer.from(utf16leBody);
  for (let index = 0; index < utf16beBody.length; index += 2) {
    [utf16beBody[index], utf16beBody[index + 1]] = [utf16beBody[index + 1], utf16beBody[index]];
  }
  const utf16be = Buffer.concat([Buffer.from([0xfe, 0xff]), utf16beBody]);
  assert.deepEqual(decodeChatGptLuauSource(utf16be), {
    source: "print('utf16')\r\n",
    encoding: "utf-16be",
  });

  assert.deepEqual(decodeChatGptLuauSource(utf16leBody), {
    source: "print('utf16')\r\n",
    encoding: "utf-16le",
  });
  assert.deepEqual(decodeChatGptLuauSource(Buffer.from([0x2d, 0x2d, 0x20, 0x93, 0x70, 0x61, 0x74, 0x63, 0x68, 0x94])), {
    source: "-- “patch”",
    encoding: "windows-1252",
  });
});

test("ChatGPT Luau routing rejects sandbox path strings before execution", () => {
  assert.equal(isChatGptSandboxPathOnly("/mnt/data/patched-script.luau"), true);
  assert.equal(isChatGptSandboxPathOnly("  /mnt/data/patched-script.luau  "), true);
  assert.equal(isChatGptSandboxPathOnly("print('real source')"), false);
  const instructions = readFileSync(new URL("../src/mcp-server.ts", import.meta.url), "utf8");
  assert.match(instructions, /Never pass a \/mnt\/data path or bare file_id/);
  assert.match(instructions, /Never invent LZ4, Base64, or chunked transfer workarounds/);
});

test("ChatGPT file redirects are validated before following them", async () => {
  const originalFetch = globalThis.fetch;
  const requested = [];
  globalThis.fetch = async (url) => {
    requested.push(String(url));
    return new Response(null, {
      status: 302,
      headers: { location: "https://127.0.0.1/private" },
    });
  };

  try {
    await assert.rejects(
      downloadOpenAIFile({
        download_url: "https://files.openai.com/file_123",
        file_id: "file_123",
        file_name: "payload.luau",
      }),
      /local or private/
    );
    assert.deepEqual(requested, ["https://files.openai.com/file_123"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("ChatGPT file streaming enforces its byte ceiling", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("12345678", { status: 200 });

  try {
    await assert.rejects(
      downloadOpenAIFile(
        {
          download_url: "https://files.openai.com/file_123",
          file_id: "file_123",
          file_name: "payload.luau",
        },
        6
      ),
      /exceeds the 6-byte limit/
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});