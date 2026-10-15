import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relative) => fs.readFileSync(path.join(root, relative), "utf8");
const javaRoot = "android-manager/app/src/main/java/com/ltseverydayyou/robloxmcpmanager";
const mainActivity = read(`${javaRoot}/MainActivity.java`);
const connectorLoader = read(`${javaRoot}/ConnectorLoader.java`);
const bridgeService = read(`${javaRoot}/BridgeService.java`);
const screenshotService = read(`${javaRoot}/AndroidScreenshotService.java`);
const externalSettings = read(`${javaRoot}/ExternalSettings.java`);
const accessibilityConfig = read("android-manager/app/src/main/res/xml/accessibility_service_config.xml");
const tunnelClient = read(`${javaRoot}/TunnelClient.java`);
const tunnelService = read(`${javaRoot}/TunnelService.java`);
const connectProxy = read(`${javaRoot}/AndroidConnectProxy.java`);
const trustBundle = read(`${javaRoot}/AndroidTrustBundle.java`);
const installer = read(`${javaRoot}/AssetInstaller.java`);
const manifest = read("android-manager/app/src/main/AndroidManifest.xml");
const gradle = read("android-manager/app/build.gradle");
const entrypoint = read("android-manager/runtime/main.mjs");
const androidEntrypoint = read("src/android.ts");
const prepare = read("android-manager/scripts/prepare-embedded-runtime.ps1");
const updateChecker = read(`${javaRoot}/ManagerUpdateChecker.java`);
const updateProvider = read(`${javaRoot}/UpdateFileProvider.java`);
const runtimeUpdateChecker = read(`${javaRoot}/RuntimeUpdateChecker.java`);
const primaryServer = read("src/bridge/handlers/server/primary.ts");
const secondaryServer = read("src/bridge/handlers/server/secondary.ts");
const androidMcp = read("src/http/android-mcp.ts");
const buildAndroid = read("scripts/build-android-manager.ps1");
const runtimeReleaseBuilder = read("scripts/prepare-android-runtime-release.mjs");
const patchAndroidRuntimeDeps = read("scripts/patch-android-runtime-deps.mjs");
const runtimeWorkflow = read(".github/workflows/publish-android-runtime.yml");
const androidApkWorkflow = read(".gitlab-ci.yml") + read("scripts/gitlab-build.ps1");
const gitlabReleases = read(`${javaRoot}/GitLabReleases.java`);
const activityLayout = read("android-manager/app/src/main/res/layout/activity_main.xml");
const dashboardHtml = read("src/http/assets/dashboard/index.html");
const dashboardJs = read("src/http/assets/dashboard/dashboard.js");
const dashboardCss = read("src/http/assets/dashboard/dashboard.css");
const configDir = read("src/platform/config-dir.ts");
const semanticSettings = read("src/semantic/settings.ts");
const decompilerSettings = read("src/decompiler/settings.ts");
const packageVersion = JSON.parse(read("package.json")).version;



test("Android manager renders the shared localhost dashboard UI in a WebView", () => {
  assert.match(activityLayout, /managerWebView/);
  assert.match(activityLayout, /android:visibility="gone"/);
  assert.match(gradle, /\.\.\/\.\.\/src\/http\/assets/);
  assert.match(mainActivity, /readAssetText\("dashboard\/index\.html"\)/);
  assert.match(mainActivity, /readAssetText\("dashboard\/dashboard\.css"\)/);
  assert.match(mainActivity, /readAssetText\("dashboard\/dashboard\.js"\)/);
  assert.match(mainActivity, /addJavascriptInterface\(new AndroidManagerBridge\(\), "AndroidManager"\)/);
  assert.match(mainActivity, /loadDataWithBaseURL\("http:\/\/127\.0\.0\.1:"/);
  assert.match(dashboardHtml, /id="androidManagerSettings"/);
  assert.match(dashboardHtml, /id="androidStopBridgeButton">Stop bridge<\/button>/);
  assert.match(dashboardHtml, /android-manager-actions/);
  assert.match(dashboardJs, /AndroidManager\.stopBridge/);
  assert.match(dashboardJs, /ANDROID_MANAGER/);
  assert.match(dashboardJs, /if \(ANDROID_MANAGER\) \{[\s\S]*showView\('settings'\);/);
});

test("Android manager persists user settings in shared Android MCP storage", () => {
  assert.match(manifest, /MANAGE_EXTERNAL_STORAGE/);
  assert.match(externalSettings, /Environment\.getExternalStorageDirectory\(\)/);
  assert.match(externalSettings, /DIRECTORY_NAME = "Android MCP"/);
  assert.match(externalSettings, /FILE_NAME = "settings\.json"/);
  assert.match(externalSettings, /fallbackPreferences/);
  assert.match(externalSettings, /loadFallbackSettings/);
  assert.match(externalSettings, /mirrorFallbackSettings/);
  assert.match(externalSettings, /if \(!hasStorageAccess\(context\)\) return true/);
  assert.match(mainActivity, /ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION/);
  assert.match(mainActivity, /new ExternalSettings\(this\)/);
  assert.match(bridgeService, /new ExternalSettings\(this\)/);
  assert.doesNotMatch(bridgeService, /bridge_service_settings/);
  assert.match(dashboardJs, /window\.AndroidManager\.getSetting/);
  assert.match(dashboardJs, /window\.AndroidManager\.putSetting/);
  assert.match(dashboardJs, /Saved in the app\. Grant Android MCP storage access to also preserve these settings across reinstall\./);
  assert.match(configDir, /"Android MCP"/);
  assert.match(semanticSettings, /getRobloxMcpConfigDir\(\)/);
  assert.match(decompilerSettings, /getRobloxMcpConfigDir\(\)/);
});

test("Android manager exposes snapshot support controls", () => {
  assert.match(activityLayout, /snapshotSupportButton/);
  assert.match(activityLayout, /snapshotStatus/);
  assert.match(mainActivity, /updateSnapshotSupportStatus/);
  assert.match(mainActivity, /ACCESSIBILITY_DETAILS_SETTINGS/);
  assert.match(mainActivity, /Settings\.ACTION_ACCESSIBILITY_SETTINGS/);
  assert.match(mainActivity, /ENABLED_ACCESSIBILITY_SERVICES/);
  assert.match(mainActivity, /AndroidScreenshotService\.class/);
});

test("Android APK builds reject a changed signing certificate", () => {
  assert.match(buildAndroid, /SigningKeystore/);
  assert.match(buildAndroid, /apksigner\.bat/);
  assert.match(buildAndroid, /certificate SHA-256 digest/);
  assert.match(buildAndroid, /signing certificate mismatch/i);
});

test("Android manager owns an isolated embedded foreground service", () => {
  assert.match(manifest, /android:name="\.BridgeService"/);
  assert.match(manifest, /android:process=":bridge"/);
  assert.match(manifest, /android:foregroundServiceType="specialUse"/);
  assert.match(manifest, /FOREGROUND_SERVICE_SPECIAL_USE/);
  assert.doesNotMatch(manifest, /com\.termux/);
  assert.match(bridgeService, /NativeNode\.start/);
  assert.match(bridgeService, /Process\.killProcess\(Process\.myPid\(\)\)/);
  assert.match(bridgeService, /START_STICKY/);
  assert.match(bridgeService, /desiredRunning/);
  assert.match(bridgeService, /NATIVE_NODE_STARTING/);
  assert.match(bridgeService, /ERROR.*getClass/s);
  assert.match(mainActivity, /refreshStatus\(true, 30\)/);
});


test("Android screenshot capture is localhost-only and accessibility-gated", () => {
  assert.match(manifest, /android:name="\.AndroidScreenshotService"/);
  assert.match(manifest, /BIND_ACCESSIBILITY_SERVICE/);
  assert.match(accessibilityConfig, /android:canTakeScreenshot="true"/);
  assert.match(screenshotService, /127\.0\.0\.1/);
  assert.match(screenshotService, /takeScreenshot\(Display\.DEFAULT_DISPLAY/);
  assert.match(screenshotService, /Base64\.NO_WRAP/);
  assert.match(accessibilityConfig, /android:canTakeScreenshot="true"/);
  assert.match(accessibilityConfig, /android:canRetrieveWindowContent="false"/);
  assert.doesNotMatch(accessibilityConfig, /typeAllMask/);
});
test("embedded Node runtime is pinned to ARM64 and checksum verified", () => {
  assert.match(gradle, /abiFilters "arm64-v8a"/);
  assert.match(prepare, /nodejs-mobile-v18\.17\.3-android\.zip/);
  assert.match(prepare, /d0d1a85314272bd13a16aeb08a88be2a456f323ed80bcbe8ca31bfb83e6d26fc/);
  assert.match(prepare, /Get-FileHash.*SHA256/);
  assert.match(prepare, /node_modules\\npm\\bin\\npm-cli\.js/);
  assert.match(prepare, /libc\+\+_shared\.so/);
  assert.match(prepare, /repoRoot "connector\.luau"/);
  assert.match(prepare, /arm64-r9/);
  assert.match(gradle, /jniLibs\/arm64-v8a\/libc\+\+_shared\.so/);
  assert.match(gradle, /assets\/nodejs-project\/connector\.luau/);
  assert.match(mainActivity, /Node\.js: EMBEDDED 18\.17\.1/);
  assert.match(mainActivity, /Git: NOT REQUIRED/);
  assert.match(gradle, /buildConfigField "String", "MCP_VERSION"/);
  assert.match(mainActivity, /Repository: MCP v" \+ BuildConfig\.MCP_VERSION/);
});

test("runtime asset activation preserves the previous working bundle", () => {
  assert.match(installer, /embedded-runtime-staging/);
  assert.match(installer, /embedded-runtime-previous/);
  assert.match(installer, /previous\.renameTo\(runtime\)/);
  assert.match(installer, /\.installed-version/);
  assert.match(installer, /runtime-update-id\.txt/);
  assert.match(installer, /RuntimeUpdateChecker\.UPDATE_ID_MARKER/);
});

test("APK upgrades refresh stale embedded runtime dependencies", () => {
  assert.match(installer, /sha256NormalizedTextAsset\(context\.getAssets\(\), ASSET_ROOT \+ "\/package\.json"\)/);
  assert.match(installer, /sha256NormalizedTextFile\(runtimePackage\)/);
  assert.match(installer, /runtimeMatchesBundledDependencies/);
});



test("Android runtime dependency fingerprints ignore host line endings", () => {
  assert.match(installer, /replace\("\\r\\n", "\\n"\)\.replace\("\\r", "\\n"\)/);
  assert.match(runtimeUpdateChecker, /dependencyFingerprint\(runtimePackage\)/);
  assert.match(runtimeUpdateChecker, /replace\("\\r\\n", "\\n"\)/);
  assert.match(runtimeReleaseBuilder, /replace\(\/\\r\\n\?\/g, "\\n"\)/);
});

test("Android MCP source updates are prompted, verified, and atomically activated", () => {
  assert.match(mainActivity, /checkRuntimeUpdate\(false\)/);
  assert.match(mainActivity, /runtimeUpdateButton/);
  assert.match(mainActivity, /MCP source update available/);
  assert.match(runtimeUpdateChecker, /MCP source update available/);
  assert.match(runtimeUpdateChecker, /NotificationManager/);
  assert.match(bridgeService, /UPDATE_CHECK_INTERVAL_MS/);
  assert.match(activityLayout, /Check MCP source update/);
  assert.match(runtimeUpdateChecker, /GitLabReleases\.API \+ "\/runtime-latest"/);
  assert.match(runtimeUpdateChecker, /SHA-256/);
  assert.match(runtimeUpdateChecker, /MAX_ARCHIVE_BYTES/);
  assert.match(runtimeUpdateChecker, /runtime-update\.json/);
  assert.match(runtimeUpdateChecker, /dist\/android\.js/);
  assert.match(runtimeUpdateChecker, /embedded-runtime-before-source-update/);
  assert.match(runtimeUpdateChecker, /renameTo\(runtime\)/);
  assert.match(runtimeReleaseBuilder, /runtimeApi: 1/);
  assert.match(runtimeReleaseBuilder, /RobloxMcpRuntime-v/);
  assert.match(runtimeWorkflow, /Publish rolling runtime release/);
  assert.match(runtimeWorkflow, /contents: write/);
});

test("Android manager release checks notify separately from MCP source updates", () => {
  assert.match(mainActivity, /checkManagerUpdate\(false\)/);
  assert.match(mainActivity, /checkManagerUpdate\(true\)/);
  assert.match(updateChecker, /manager_updates/);
  assert.match(updateChecker, /Roblox MCP Manager update available/);
  assert.match(updateChecker, /NotificationManager/);
  assert.match(bridgeService, /ManagerUpdateChecker\.check/);
  assert.match(bridgeService, /ManagerUpdateChecker\.notifyAvailable/);
  assert.match(activityLayout, /App update/);
  assert.match(mainActivity, /showManagerUpdatePrompt\(result\)/);
  assert.match(mainActivity, /Android manager update available/);
  assert.match(mainActivity, /dismissedManagerUpdate/);
  assert.match(mainActivity, /Download & install/);
});



test("Android manager detects refreshed same-version APKs by installed APK digest", () => {
  assert.match(updateChecker, /isUpdateAvailable\(Context context, Result result\)/);
  assert.match(updateChecker, /context\.getApplicationInfo\(\)\.sourceDir/);
  assert.match(updateChecker, /sha256\(installedApk\)/);
  assert.match(updateChecker, /String updateKey\(\)/);
  assert.match(mainActivity, /result\.updateKey\(\)/);
  assert.match(bridgeService, /ManagerUpdateChecker\.isUpdateAvailable\(this, result\)/);
  assert.match(gradle, /versionCode 37/);
  assert.match(gradle, /versionName "0\.5\.9"/);
});

test("Android manager chooses the highest published APK version instead of the first release asset", () => {
  assert.match(updateChecker, /Result bestStable = null/);
  assert.match(updateChecker, /compareVersions\(candidate\.version, bestStable\.version\) > 0/);
  assert.match(updateChecker, /Result selected = bestStable != null \? bestStable : bestDebug/);
});

test("embedded bridge and executor loader stay on Android localhost", () => {
  assert.match(entrypoint, /bridgeHost = process\.argv\[5\] \|\| "127\.0\.0\.1"/);
  assert.match(entrypoint, /ROBLOX_MCP_HOST = bridgeHost/);
  assert.match(entrypoint, /ROBLOX_MCP_UPDATE_CHECK = "false"/);
  assert.match(connectorLoader, /127\.0\.0\.1:/);
  assert.match(mainActivity, /http:\/\/127\.0\.0\.1:/);
  assert.match(mainActivity, /ConnectorLoader\.fetch\(targetPort\)/);
  assert.doesNotMatch(mainActivity.slice(mainActivity.indexOf("private void copyLoader()"), mainActivity.indexOf("private void copyPcRelayArguments()")), /while getgenv/);
  assert.match(connectorLoader, /\/script\.luau/);
  assert.match(connectorLoader, /gitlab\.com\/ltseverydayyou\/roblox-mcp-bridge\/-\/raw\/main/);
  assert.match(entrypoint, /dist\/android\.js/);
  assert.doesNotMatch(androidEntrypoint, /StdioServerTransport/);
  assert.match(androidEntrypoint, /await boot\(\)/);
});

test("executor connector accepts mobile request API aliases and reports registration failures", () => {
  const connector = read("connector.luau");
  assert.match(connector, /ExecutorRequest = http_request/);
  assert.match(connector, /ExecutorRequest = httprequest/);
  assert.match(connector, /ExecutorRequest = syn\.request/);
  assert.match(connector, /ExecutorRequest = http\.request/);
  assert.match(connector, /HTTP bridge registration failed:/);
  assert.match(connector, /GetResponseStatus/);
  assert.match(connector, /GetResponseBody/);
});

test("Android LAN hosting uses the phone IPv4 address without a relay password", () => {
  assert.match(dashboardHtml, /Host MCP site on this phone's LAN IP/);
  assert.match(mainActivity, /findLanIpv4Address\(\)/);
  assert.match(mainActivity, /managerBaseUrl\(\)/);
  assert.match(mainActivity, /BridgeService\.start\(this, port\(\), lanMode \? "0\.0\.0\.0" : "127\.0\.0\.1"\)/);
  assert.match(mainActivity, /--baseurl/);
  assert.doesNotMatch(mainActivity, /"--relay-token"/);
  assert.doesNotMatch(mainActivity, /String lanToken\(\)/);
  assert.match(bridgeService, /remove\("lanToken"\)/);
  assert.match(entrypoint, /delete process\.env\.ROBLOX_MCP_LAN_TOKEN/);
  assert.match(dashboardJs, /LAN MCP site:/);
});

test("official ARM64 tunnel transport never persists a runtime key", () => {
  assert.doesNotMatch(mainActivity, /putString\("runtimeKey"/);
  assert.match(mainActivity, /runtimeKeyField\.setText\(""\)/);
  assert.doesNotMatch(mainActivity, /Tunnel transport is not embedded yet/);
  assert.match(prepare, /tunnel-client-v\$tunnelVersion-linux-arm64\.zip/);
  assert.match(prepare, /6813878a3edb82ebebb32fe5a859bc6327a81cce5bc7b635a2313174d26365d6/);
  assert.match(gradle, /libtunnel-client\.so/);
  assert.match(manifest, /android:name="\.TunnelService"/);
  assert.match(manifest, /android:process=":tunnel"/);
  assert.match(tunnelClient, /CONTROL_PLANE_API_KEY/);
  assert.match(tunnelClient, /CONTROL_PLANE_HTTP_PROXY/);
  assert.match(tunnelClient, /CA_BUNDLE/);
  assert.doesNotMatch(tunnelClient, /SSL_CERT_FILE/);
  assert.match(tunnelService, /AndroidConnectProxy/);
  assert.match(tunnelService, /AndroidTrustBundle\.write/);
  assert.match(connectProxy, /127\.0\.0\.1/);
  assert.match(connectProxy, /api\.openai\.com/);
  assert.match(connectProxy, /mtls\.api\.openai\.com/);
  assert.match(connectProxy, /port != 443/);
  assert.match(connectProxy, /InetAddress\.getAllByName/);
  assert.match(connectProxy, /HTTP\/1\.1 200 Connection Established/);
  assert.match(trustBundle, /TrustManagerFactory\.getDefaultAlgorithm/);
  assert.match(trustBundle, /getAcceptedIssuers/);
  assert.match(trustBundle, /BEGIN CERTIFICATE/);
  assert.doesNotMatch(trustBundle, /ALLOW_ALL|checkServerTrusted.*\{\s*\}/s);
  assert.match(tunnelClient, /sample_mcp_remote_no_auth/);
  assert.match(tunnelClient, /http:\/\/127\.0\.0\.1:.*\/mcp/);
  assert.match(tunnelService, /START_NOT_STICKY/);
  assert.match(tunnelService, /removeExtra\(EXTRA_RUNTIME_KEY\)/);
  assert.match(tunnelService, /ACTION_RESTART/);
  assert.match(tunnelService, /One-tap tunnel restart requested/);
  assert.match(tunnelService, /activeRuntimeKey = null/);
  assert.match(mainActivity, /restartTunnelButton/);
  assert.match(tunnelService, /\/readyz/);
  assert.match(tunnelService, /READY tunnel-client/);
  assert.match(tunnelService, /NOT READY/);
  assert.match(mainActivity, /state\.startsWith\("READY"\)/);
  assert.match(mainActivity, /automatic tunnel doctor/);
  assert.match(mainActivity, /\/ui/);
  assert.doesNotMatch(tunnelService, /SharedPreferences/);
});

test("Android MCP HTTP transport is enabled only in the embedded runtime and restricted to loopback", () => {
  assert.match(entrypoint, /ROBLOX_MCP_HTTP = "true"/);
  assert.match(primaryServer, /isAndroidMcpRequest/);
  assert.match(androidMcp, /StreamableHTTPServerTransport/);
  assert.match(androidMcp, /sessionIdGenerator: undefined/);
  assert.doesNotMatch(androidMcp, /const sessions = new Map/);
  assert.match(androidMcp, /Stateless HTTP MCP accepts POST requests only/);
  assert.match(androidMcp, /Request received:/);
  assert.match(androidMcp, /isLoopback\(req\.socket\.remoteAddress\)/);
  assert.match(androidMcp, /restricted to localhost/);
  assert.match(androidMcp, /oauth-protected-resource/);
  assert.match(primaryServer, /isAndroidOAuthDiscoveryRequest/);
  assert.match(primaryServer, /res\.writeHead\(404/);
  assert.match(primaryServer, /authorization_servers: \[\]/);
  assert.doesNotMatch(primaryServer, /OAuth protected-resource metadata is not advertised/);
});

test("Android manager explains ChatGPT plugin setup and background survival", () => {
  assert.match(mainActivity, /platform\.openai\.com\/settings\/organization\/api-keys/);
  assert.match(mainActivity, /platform\.openai\.com\/settings\/organization\/tunnels/);
  assert.match(mainActivity, /chatgpt\.com\/plugins/);
  assert.match(mainActivity, /Authentication: No Auth/);
  assert.match(mainActivity, /ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS/);
  assert.match(mainActivity, /isIgnoringBatteryOptimizations/);
  assert.match(manifest, /REQUEST_IGNORE_BATTERY_OPTIMIZATIONS/);
});

test("built-in console keeps vertical touch gestures inside its own scroller", () => {
  assert.match(mainActivity, /ScrollingMovementMethod/);
  assert.match(mainActivity, /requestDisallowInterceptTouchEvent\(true\)/);
  assert.match(mainActivity, /canScrollVertically/);
});

test("Android manager motion is lightweight and follows the system animation setting", () => {
  assert.match(activityLayout, /android:id="@\+id\/contentRoot"/);
  assert.match(activityLayout, /android:animateLayoutChanges="true"/);
  assert.match(mainActivity, /ValueAnimator\.areAnimatorsEnabled\(\)/);
  assert.match(mainActivity, /animateScreenEntrance\(\)/);
  assert.match(mainActivity, /scaleX\(pressed \? 0\.97f : 1f\)/);
  assert.match(mainActivity, /setStatusBusy\(tunnelStatus, true\)/);
});

test("app updates verify signatures and support external force-reinstall recovery", () => {
  assert.match(updateChecker, /RobloxMcpManager-Android-v/);
  assert.match(updateChecker, /GitLabReleases\.API \+ "\?per_page=20"/);
  assert.match(gitlabReleases, /assets\.optJSONArray\("links"\)/);
  assert.match(gitlabReleases, /direct_asset_url/);
  assert.match(gitlabReleases, /validateDownloadUrl/);
  assert.match(updateChecker, /optBoolean\("prerelease"/);
  assert.match(updateChecker, /bestDebug/);
  assert.match(updateChecker, /match\.group\(1\)/);
  assert.match(updateChecker, /Keep a trailing build-flavor "-debug" out of the manifest version group/);
  assert.match(gradle, /RobloxMcpManager-Android-v\$\{android\.defaultConfig\.versionName\}\.apk/);
  assert.doesNotMatch(gradle, /rename \{ "RobloxMcpManager-Android-v\$\{android\.defaultConfig\.versionName\}-debug\.apk"/);
  assert.match(buildAndroid, /RobloxMcpManager-Android-v\$version\.apk/);
  assert.doesNotMatch(buildAndroid, /RobloxMcpManager-Android-v\$version-debug\.apk/);
  assert.match(updateChecker, /MessageDigest\.getInstance\("SHA-256"\)/);
  assert.match(updateChecker, /GET_SIGNING_CERTIFICATES/);
  assert.match(updateChecker, /sameSigners/);
  assert.match(updateChecker, /VerifiedDownload/);
  assert.match(updateChecker, /stageForcedUpdate/);
  assert.match(updateChecker, /new File\(ExternalSettings\.directory\(\), "updates"\)/);
  assert.doesNotMatch(updateChecker, /DownloadManager/);
  assert.match(updateChecker, /ACTION_OPEN_DOCUMENT_TREE/);
  assert.match(updateChecker, /ACTION_DELETE/);
  assert.doesNotMatch(updateChecker, /FORCE-UPDATE-README\.txt/);
  assert.match(mainActivity, /Signing certificate changed/);
  assert.match(mainActivity, /Prepare force update/);
  assert.match(mainActivity, /Open update folder/);
  assert.match(mainActivity, /Uninstall old app/);
  assert.match(updateChecker, /openUpdateFolder/);
  assert.match(updateChecker, /ACTION_MANAGE_UNKNOWN_APP_SOURCES/);
  assert.match(updateChecker, /application\/vnd\.android\.package-archive/);
  assert.match(updateChecker, /FLAG_GRANT_READ_URI_PERMISSION/);
  assert.doesNotMatch(updateChecker, /openDownload\s*\(/);
  assert.match(updateProvider, /ParcelFileDescriptor\.MODE_READ_ONLY/);
  assert.match(updateProvider, /Unsupported update URI/);
  assert.match(manifest, /REQUEST_INSTALL_PACKAGES/);
  assert.match(manifest, /android:name="\.UpdateFileProvider"/);
  assert.match(manifest, /android:exported="false"/);
  assert.match(mainActivity, /Download & install/);
  assert.match(mainActivity, /resumePendingInstall/);
});



test("Android runtime patches current fast-uri for embedded Node 18 compatibility", () => {
  const runtimePackage = JSON.parse(read("android-manager/runtime/package.json"));
  assert.equal(runtimePackage.dependencies["fast-uri"], "3.1.8");
  assert.equal(runtimePackage.overrides["fast-uri"], "3.1.8");
  assert.match(patchAndroidRuntimeDeps, /fast-uri 3\.1\.8/);
  assert.match(patchAndroidRuntimeDeps, /\\P\{ASCII\}/);
  assert.match(patchAndroidRuntimeDeps, /x00-.*x7F/);
  assert.match(prepare, /patch-android-runtime-deps\.mjs/);
  assert.match(runtimeWorkflow, /android-runtime-smoke/);
  assert.match(runtimeWorkflow, /npm install --prefix "\$runtime_dir"/);
  assert.match(runtimeWorkflow, /patch-android-runtime-deps\.mjs/);
});

test("Android dashboard can clear stale manager update caches", () => {
  assert.match(dashboardHtml, /androidClearUpdateCacheButton/);
  assert.match(dashboardJs, /clearUpdateCache/);
  assert.match(mainActivity, /confirmClearUpdateCache/);
  assert.match(updateChecker, /updateCacheStats/);
  assert.match(updateChecker, /clearUpdateCache/);
  assert.match(updateChecker, /ExternalSettings\.directory\(\), "updates"/);
});

test("GitLab CI requires the established Android signing identity before publishing", () => {
  assert.match(androidApkWorkflow, /PUBLISH_APPS/);
  assert.match(androidApkWorkflow, /saas-windows-medium-amd64/);
  assert.match(androidApkWorkflow, /ANDROID_SIGNING_KEYSTORE_B64/);
  assert.match(androidApkWorkflow, /debug\.keystore/);
  assert.match(androidApkWorkflow, /build-android-manager\.ps1/);
  assert.doesNotMatch(androidApkWorkflow, /-AllowSigningCertificateMismatch/);
  assert.match(androidApkWorkflow, /publish-gitlab-release\.mjs android/);
  assert.match(androidApkWorkflow, /Refusing to generate a different signing identity/);
  assert.match(buildAndroid, /SigningKeystore/);
});

test("embedded Android bridge stays alive and preserves JavaScript startup failures", () => {
  assert.match(entrypoint, /setInterval\(\(\) => \{\}, 60_000\)/);
  assert.match(entrypoint, /Bridge module loaded; embedded runtime keepalive active/);
  assert.match(entrypoint, /JavaScript startup failed/);
  assert.match(bridgeService, /preserving JavaScript failure/);
  assert.match(runtimeWorkflow, /Smoke test packaged Android runtime on Node 18/);
});

test("shared Android dashboard restores ChatGPT file cache controls", () => {
  assert.match(dashboardHtml, /androidChatGptFilesList/);
  assert.match(dashboardHtml, /androidRefreshChatGptFilesButton/);
  assert.match(dashboardHtml, /androidClearChatGptFilesButton/);
  assert.match(mainActivity, /getChatGptFiles\(\)/);
  assert.match(mainActivity, /exportChatGptFile\(String name\)/);
  assert.match(mainActivity, /deleteChatGptFile\(String name\)/);
  assert.match(mainActivity, /clearChatGptFiles\(\)/);
  assert.match(dashboardJs, /refreshAndroidChatGptFiles/);
});


test("Android dashboard restores legacy manager shortcuts", () => {
  assert.match(dashboardHtml, /id="androidRefreshStatusButton"/);
  assert.match(dashboardHtml, /id="androidDashboardButton"/);
  assert.match(dashboardHtml, /id="androidCopySetupStepsButton"/);
  assert.match(dashboardHtml, /Copy PC MCP relay arguments/);
  assert.match(dashboardHtml, /Open tunnel diagnostics/);
  assert.match(mainActivity, /@JavascriptInterface public void refreshStatus\(\)/);
  assert.match(mainActivity, /@JavascriptInterface public void openDashboard\(\)/);
  assert.match(mainActivity, /@JavascriptInterface public void copyChatGptChecklist\(\)/);
  assert.match(dashboardJs, /AndroidManager\.refreshStatus\(\)/);
  assert.match(dashboardJs, /AndroidManager\.openDashboard\(\)/);
  assert.match(dashboardJs, /AndroidManager\.copyChatGptChecklist\(\)/);
});


test("Android APK uses a settings-only dashboard shell", () => {
  assert.match(dashboardJs, /document\.body\.classList\.add\('android-manager-mode'\)/);
  assert.match(dashboardJs, /if \(ANDROID_MANAGER\) \{[\s\S]*initAndroidManagerUi\(\);[\s\S]*showView\('settings'\);[\s\S]*\} else \{/);
  assert.match(dashboardCss, /body\.android-manager-mode \.sidebar/);
  assert.match(dashboardCss, /#viewSettings > \.settings-card/);
  assert.match(dashboardHtml, /Android manager logs/);
  assert.match(dashboardJs, /else if \(name === 'settings'\) \{[^\n]*if \(!ANDROID_MANAGER\) loadSettings\(\);/);
  assert.match(dashboardJs, /async function loadSettings\(\) \{\s*if \(ANDROID_MANAGER\) return;/);
  assert.match(dashboardCss, /body\.android-manager-mode \.settings-card-actions,[\s\S]*display: grid !important/);
});

test("Android runtime API key can be temporary or persisted", () => {
  assert.match(dashboardHtml, /id="androidSaveRuntimeKey"/);
  assert.match(dashboardHtml, /Save runtime API key in \/storage\/emulated\/0\/Android MCP\/settings\.json/);
  assert.match(mainActivity, /saveTunnelRuntimeApiKey/);
  assert.match(mainActivity, /tunnelRuntimeApiKey/);
  assert.match(mainActivity, /resolveTunnelRuntimeKey/);
  assert.match(dashboardJs, /updateRuntimeKeyPreference/);
  assert.match(dashboardJs, /persistRuntimeKey/);
});

test("Android tunnel start always applies the current tunnel ID", () => {
  assert.match(mainActivity, /TunnelClient\.configure\(this, profile, tunnelId, bridgePort\)/);
  assert.match(mainActivity, /automatic tunnel configure/);
  assert.match(mainActivity, /configuredTunnelId/);
  assert.match(dashboardHtml, /Start\/Doctor always regenerate the tunnel profile from the current Tunnel ID/);
});

test("Android WebView respects system bars", () => {
  assert.match(mainActivity, /applySystemBarInsets\(\)/);
  assert.match(mainActivity, /WindowInsets\.Type\.systemBars\(\)/);
  assert.match(mainActivity, /view\.setPadding\(left, top, right, bottom\)/);
});
