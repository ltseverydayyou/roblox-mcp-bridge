using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace RobloxMcpWebManager
{
    internal sealed class ProcResult
    {
        public int Code;
        public string Out = "";
        public string Error = "";
    }

    internal sealed partial class ManagerForm : Form
    {
        private readonly WebView2 web = new WebView2();
        private readonly JavaScriptSerializer json = new JavaScriptSerializer();
        private readonly string appDir;
        private readonly string managerUrl;
        private readonly string configDir;
        private readonly string configPath;
        private Dictionary<string, object> config = new Dictionary<string, object>(StringComparer.OrdinalIgnoreCase);
        private string runtimeApiKeyMemory = "";
        private Process tunnelProcess;
        private Process bridgeProcess;
        private IntPtr bridgeJob = IntPtr.Zero;
        private System.Windows.Forms.Timer sourceUpdateTimer;
        private System.Windows.Forms.Timer managerUpdateTimer;
        private bool managerUpdateChecked;
        private string lastSourceNotificationKey = "";
        private string lastManagerNotificationKey = "";
        private readonly SemaphoreSlim updateGate = new SemaphoreSlim(1, 1);
        private ManagerRelease managerRelease;
        private DateTime updateCheckedAt = DateTime.MinValue;
        private bool updateInstalling;
        private bool closing;

        [DllImport("user32.dll")]
        private static extern IntPtr GetForegroundWindow();

        [DllImport("user32.dll")]
        private static extern bool IsIconic(IntPtr hWnd);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
        private static extern IntPtr CreateJobObject(IntPtr lpJobAttributes, string lpName);

        [DllImport("kernel32.dll")]
        private static extern bool SetInformationJobObject(IntPtr hJob, int JobObjectInfoClass, IntPtr lpJobObjectInfo, uint cbJobObjectInfoLength);

        [DllImport("kernel32.dll")]
        private static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);

        [DllImport("kernel32.dll")]
        private static extern bool CloseHandle(IntPtr hObject);

        [StructLayout(LayoutKind.Sequential)]
        private struct IO_COUNTERS
        {
            public ulong ReadOperationCount;
            public ulong WriteOperationCount;
            public ulong OtherOperationCount;
            public ulong ReadTransferCount;
            public ulong WriteTransferCount;
            public ulong OtherTransferCount;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct JOBOBJECT_BASIC_LIMIT_INFORMATION
        {
            public long PerProcessUserTimeLimit;
            public long PerJobUserTimeLimit;
            public uint LimitFlags;
            public UIntPtr MinimumWorkingSetSize;
            public UIntPtr MaximumWorkingSetSize;
            public uint ActiveProcessLimit;
            public UIntPtr Affinity;
            public uint PriorityClass;
            public uint SchedulingClass;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
        {
            public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
            public IO_COUNTERS IoInfo;
            public UIntPtr ProcessMemoryLimit;
            public UIntPtr JobMemoryLimit;
            public UIntPtr PeakProcessMemoryUsed;
            public UIntPtr PeakJobMemoryUsed;
        }

        private const int JobObjectExtendedLimitInformation = 9;
        private const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;

        public ManagerForm()
        {
            appDir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar);
            managerUrl = "https://manager.local/manager.html?ui=" + Sha256File(Path.Combine(appDir, "manager.html"));
            string dataDir = Environment.GetEnvironmentVariable("ROBLOX_MCP_MANAGER_DATA_DIR");
            configDir = String.IsNullOrWhiteSpace(dataDir) ? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "RobloxMcpManager") : Path.GetFullPath(dataDir);
            configPath = Path.Combine(configDir, "web-manager-config.json");
            string launchTunnelKey = (Environment.GetEnvironmentVariable("CONTROL_PLANE_API_KEY") ?? "").Trim();
            Environment.SetEnvironmentVariable("CONTROL_PLANE_API_KEY", null);
            LoadConfig();
            if (!String.IsNullOrEmpty(launchTunnelKey)) runtimeApiKeyMemory = launchTunnelKey;
            string packagedManager = Environment.GetEnvironmentVariable("ROBLOX_MCP_MANAGER_EXE");
            if (!String.IsNullOrWhiteSpace(packagedManager) && File.Exists(packagedManager))
            {
                config["managerExecutable"] = packagedManager;
                try { SaveConfig(); } catch { }
            }

            Text = "Roblox MCP Manager";
            Width = 1080;
            Height = 740;
            MinimumSize = new System.Drawing.Size(900, 600);
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = System.Drawing.Color.FromArgb(10, 10, 10);
            try { Icon = new System.Drawing.Icon(Path.Combine(appDir, "RobloxMcpManager.ico")); } catch { }

            web.Dock = DockStyle.Fill;
            Controls.Add(web);
            Shown += async (_, __) => await InitWebView();
            FormClosing += (_, __) => {
                closing = true;
                try { if (bridgeCancel != null) bridgeCancel.Cancel(); } catch { }
                try { if (sourceUpdateTimer != null) { sourceUpdateTimer.Stop(); sourceUpdateTimer.Dispose(); } } catch { }
                try { if (managerUpdateTimer != null) { managerUpdateTimer.Stop(); managerUpdateTimer.Dispose(); } } catch { }
                TryStopTunnel();
                StopBridgeProcessTree();
                CloseBridgeJob();
            };
        }

        private async Task InitWebView()
        {
            try
            {
                var userData = Path.Combine(configDir, "WebView2");
                Directory.CreateDirectory(userData);
                var env = await CoreWebView2Environment.CreateAsync(null, userData);
                await web.EnsureCoreWebView2Async(env);
                web.CoreWebView2.Settings.IsPasswordAutosaveEnabled = false;
                web.CoreWebView2.Settings.AreDefaultContextMenusEnabled = false;
                web.CoreWebView2.Settings.AreDevToolsEnabled = true;
                web.CoreWebView2.Settings.IsStatusBarEnabled = false;
                web.CoreWebView2.Settings.IsZoomControlEnabled = false;
                web.CoreWebView2.WebMessageReceived += WebMessageReceived;
                web.CoreWebView2.NewWindowRequested += (_, e) => { e.Handled = true; OpenExternal(e.Uri); };
                web.CoreWebView2.SetVirtualHostNameToFolderMapping("manager.local", appDir, CoreWebView2HostResourceAccessKind.Allow);
                web.CoreWebView2.Navigate(managerUrl);
            }
            catch (Exception ex)
            {
                MessageBox.Show(ex.ToString(), "Roblox MCP Manager", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }

        private void LoadConfig()
        {
            string repo = FindBridgeRepository();
            config["repository"] = repo;
            config["address"] = "localhost:16384";
            config["tunnelClient"] = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "OpenAI", "TunnelClient", "tunnel-client.exe");
            config["profile"] = "roblox-executor";
            config["tunnelId"] = "";
            config["antigravityConfig"] = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".gemini", "config", "mcp_config.json");
            config["claudeConfig"] = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "Claude", "claude_desktop_config.json");
            config["saveRuntimeApiKey"] = false;

            try
            {
                if (File.Exists(configPath))
                {
                    var saved = json.Deserialize<Dictionary<string, object>>(File.ReadAllText(configPath, Encoding.UTF8));
                    foreach (var kv in saved) config[kv.Key] = kv.Value;
                    RestorePersistedRuntimeApiKey();
                    return;
                }

                string bundled = Environment.GetEnvironmentVariable("ROBLOX_MCP_MANAGER_CONFIG");
                var legacy = !String.IsNullOrWhiteSpace(bundled) && File.Exists(bundled)
                    ? bundled
                    : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "tidal wave", "RobloxMcpManager.config.json");
                if (File.Exists(legacy))
                {
                    var text = File.ReadAllText(legacy, Encoding.UTF8).TrimStart('\uFEFF');
                    var saved = json.Deserialize<Dictionary<string, object>>(text);
                    object v;
                    if (saved.TryGetValue("RepositoryDirectory", out v) && Directory.Exists(Convert.ToString(v))) config["repository"] = Convert.ToString(v);
                    if (saved.TryGetValue("TunnelClientExecutable", out v) && !String.IsNullOrWhiteSpace(Convert.ToString(v))) config["tunnelClient"] = Convert.ToString(v);
                    if (saved.TryGetValue("BridgeAddress", out v)) config["address"] = Convert.ToString(v);
                    if (saved.TryGetValue("ProfileName", out v)) config["profile"] = Convert.ToString(v);
                    if (saved.TryGetValue("TunnelId", out v)) config["tunnelId"] = Convert.ToString(v);
                }
            }
            catch { }

            if (Directory.Exists(repo) && File.Exists(Path.Combine(repo, "package.json"))) config["repository"] = repo;
            else if (!Directory.Exists(GetConfig("repository"))) config["repository"] = repo;
            RestorePersistedRuntimeApiKey();
        }

        private string GetConfig(string key)
        {
            object v;
            return config.TryGetValue(key, out v) ? Convert.ToString(v) ?? "" : "";
        }

        private bool GetConfigBool(string key)
        {
            object v;
            if (!config.TryGetValue(key, out v) || v == null) return false;
            bool parsed;
            if (Boolean.TryParse(Convert.ToString(v), out parsed)) return parsed;
            try { return Convert.ToBoolean(v); } catch { return false; }
        }

        private string UnprotectRuntimeApiKey(string value)
        {
            if (String.IsNullOrWhiteSpace(value)) return "";
            try
            {
                byte[] protectedBytes = Convert.FromBase64String(value);
                byte[] clear = ProtectedData.Unprotect(protectedBytes, null, DataProtectionScope.CurrentUser);
                return Encoding.UTF8.GetString(clear);
            }
            catch { return ""; }
        }

        private void RestorePersistedRuntimeApiKey()
        {
            if (!GetConfigBool("saveRuntimeApiKey"))
            {
                config.Remove("runtimeApiKeyProtected");
                runtimeApiKeyMemory = "";
                return;
            }
            runtimeApiKeyMemory = UnprotectRuntimeApiKey(GetConfig("runtimeApiKeyProtected"));
        }

        private void CaptureRuntimeKey(Dictionary<string, object> msg)
        {
            object input;
            if (!msg.TryGetValue("runtimeKey", out input)) return;
            string key = (input as string ?? "").Trim();
            if (key.Length == 0) return;
            if (key.Length > 8192 || Array.Exists(key.ToCharArray(), ch => ch < '!' || ch > '~'))
                throw new ArgumentException("Enter one runtime API key without spaces.");
            object save;
            if (msg.TryGetValue("saveRuntimeApiKey", out save) && true.Equals(save))
            {
                byte[] bytes = Encoding.UTF8.GetBytes(key);
                try
                {
                    config["runtimeApiKeyProtected"] = Convert.ToBase64String(ProtectedData.Protect(bytes, null, DataProtectionScope.CurrentUser));
                    config["saveRuntimeApiKey"] = true;
                }
                finally { Array.Clear(bytes, 0, bytes.Length); }
            }
            runtimeApiKeyMemory = key;
        }

        private void ForgetRuntimeKey()
        {
            runtimeApiKeyMemory = "";
            config.Remove("runtimeApiKeyProtected");
            config["saveRuntimeApiKey"] = false;
            SaveConfig();
            SendConfig();
            Toast("Runtime API key removed", "success", "ok");
        }

        private void SaveConfig()
        {
            Directory.CreateDirectory(configDir);
            File.WriteAllText(configPath, json.Serialize(config), new UTF8Encoding(false));
        }

        private static string RiskModePath()
        {
            string path = Environment.GetEnvironmentVariable("ROBLOX_MCP_RISK_MODE_FILE");
            return String.IsNullOrWhiteSpace(path)
                ? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".roblox-mcp", "risk-mode")
                : Path.GetFullPath(path);
        }

        private void SendRiskMode()
        {
            bool enabled = false;
            try { enabled = File.ReadAllText(RiskModePath()).Trim() == "true"; } catch (IOException) { } catch (UnauthorizedAccessException) { }
            Send(new Dictionary<string, object> { ["type"] = "riskMode", ["enabled"] = enabled });
        }

        private void SaveRiskMode(bool enabled)
        {
            string path = RiskModePath();
            string temp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                Directory.CreateDirectory(Path.GetDirectoryName(path));
                File.WriteAllText(temp, enabled ? "true" : "false", new UTF8Encoding(false));
                if (File.Exists(path)) File.Replace(temp, path, null);
                else File.Move(temp, path);
                Toast(enabled ? "Agent risk mode enabled" : "Agent risk mode disabled", "success");
            }
            finally
            {
                try { File.Delete(temp); } catch (IOException) { } catch (UnauthorizedAccessException) { }
                SendRiskMode();
            }
        }

        private void WebMessageReceived(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            if (!String.Equals(e.Source, managerUrl, StringComparison.Ordinal)) return;
            try
            {
                var msg = json.Deserialize<Dictionary<string, object>>(e.TryGetWebMessageAsString());
                string action = msg.ContainsKey("action") ? Convert.ToString(msg["action"]) : "";
                if (action == "saveConfig" || action == "startTunnel" || action == "configureTunnel")
                    CaptureRuntimeKey(msg);
                switch (action)
                {
                    case "ready":
                        string startupReady = Environment.GetEnvironmentVariable("ROBLOX_MCP_MANAGER_STARTUP_READY");
                        if (!String.IsNullOrWhiteSpace(startupReady) && String.Equals(Path.GetDirectoryName(Path.GetFullPath(startupReady)), configDir, StringComparison.OrdinalIgnoreCase))
                            File.WriteAllText(startupReady, GetInstalledVersion(), new UTF8Encoding(false));
                        ReportUpdateResult();
                        SendConfig();
                        SendRiskMode();
                        SendStatus();
                        _ = CheckManagerUpdateAsync();
                        _ = CheckSourceAsync(true);
                        EnsureUpdatePolling();
                        break;
                    case "status": SendRiskMode(); SendStatus(); break;
                    case "saveRiskMode":
                        object risk;
                        if (msg.TryGetValue("enabled", out risk) && risk is bool) SaveRiskMode((bool)risk);
                        break;
                    case "checkSource": _ = CheckSourceAsync(true); break;
                    case "updateSource": _ = UpdateSourceAsync(); break;
                    case "startBridge": _ = StartBridgeAsync(); break;
                    case "stopBridge": _ = StopBridgeAsync(false); break;
                    case "reloadBridge": _ = ReloadBridgeAsync(); break;
                    case "copyLoader": _ = CopyLoaderAsync(); break;
                    case "openDashboard": OpenDashboard(); break;
                    case "openGithub": OpenExternal("https://gitlab.com/ltseverydayyou/roblox-mcp-bridge"); break;
                    case "openRelease": OpenExternal("https://gitlab.com/ltseverydayyou/roblox-mcp-bridge/-/releases"); break;
                    case "checkManagerUpdate": managerUpdateChecked = false; _ = CheckManagerUpdateAsync(true); break;
                    case "updateManager": _ = InstallManagerUpdateAsync(); break;
                    case "browseRepository": BrowseRepository(); break;
                    case "browseTunnel": BrowseTunnel(); break;
                    case "browseAntigravityConfig": BrowseAntigravityConfig(); break;
                    case "browseClaudeConfig": BrowseClaudeConfig(); break;
                    case "forgetRuntimeKey": ForgetRuntimeKey(); break;
                    case "saveConfig": SaveConfigFromMessage(msg); break;
                    case "installNode": _ = InstallNodeAsync(); break;
                    case "installEverything": SaveConfigValuesFromMessage(msg); _ = InstallRepairAsync(); break;
                    case "installTunnelClient": _ = InstallTunnelClientAsync(); break;
                    case "restartAdmin": RestartAsAdministrator(); break;
                    case "startTunnel": _ = StartTunnelAsync(msg); break;
                    case "stopTunnel": TryStopTunnel(); break;
                    case "configureTunnel": _ = ConfigureTunnelAsync(msg); break;
                }
            }
            catch (Exception ex) { Toast(ex.Message, "error", "error"); }
        }

        private void Send(object payload)
        {
            if (closing || IsDisposed) return;
            if (InvokeRequired)
            {
                try { BeginInvoke(new Action(() => Send(payload))); } catch { }
                return;
            }
            if (web.CoreWebView2 == null) return;
            string data = json.Serialize(payload);
            try { web.CoreWebView2.ExecuteScriptAsync("window.managerReceive(" + data + ");"); }
            catch { }
        }

        private void Toast(string message, string level = "info", string logLevel = "info", string actionText = "", string action = "")
        {
            Send(new Dictionary<string, object> {
                ["type"] = "toast", ["message"] = message, ["level"] = level,
                ["logLevel"] = logLevel, ["actionText"] = actionText, ["action"] = action
            });
        }

        private void EnsureUpdatePolling()
        {
            if (sourceUpdateTimer == null)
            {
                sourceUpdateTimer = new System.Windows.Forms.Timer { Interval = 5 * 60 * 1000 };
                sourceUpdateTimer.Tick += (_, __) => _ = CheckSourceAsync(true);
                sourceUpdateTimer.Start();
            }
            if (managerUpdateTimer == null)
            {
                managerUpdateTimer = new System.Windows.Forms.Timer { Interval = 15 * 60 * 1000 };
                managerUpdateTimer.Tick += (_, __) => {
                    managerUpdateChecked = false;
                    _ = CheckManagerUpdateAsync();
                };
                managerUpdateTimer.Start();
            }
        }

        private void DeliverUpdateNotification(string title, string message, string actionText = "", string action = "")
        {
            if (closing || IsDisposed) return;
            if (InvokeRequired)
            {
                try { BeginInvoke(new Action(() => DeliverUpdateNotification(title, message, actionText, action))); } catch { }
                return;
            }

            IntPtr foregroundHwnd = GetForegroundWindow();
            bool focused = Visible && !IsIconic(Handle) && foregroundHwnd == Handle;
            if (focused)
            {
                Toast(message, "info", "warn", actionText, action);
                return;
            }

            try
            {
                ShowWindowsToast(title, message);
            }
            catch
            {
                Toast(message, "info", "warn", actionText, action);
            }
        }

        private void ShowWindowsToast(string title, string message)
        {
            Task.Run(() => {
                try
                {
                    string safeTitle = (title ?? "Roblox MCP Manager").Replace("'", "''").Replace("\r", " ").Replace("\n", " ");
                    string safeMessage = (message ?? "").Replace("'", "''").Replace("\r", " ").Replace("\n", " ");
                    string script =
                        "$ErrorActionPreference='SilentlyContinue';" +
                        "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType=WindowsRuntime] | Out-Null;" +
                        "$template=[Windows.UI.Notifications.ToastTemplateType]::ToastText02;" +
                        "$xml=[Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent($template);" +
                        "$nodes=$xml.GetElementsByTagName('text');" +
                        "$null=$nodes.Item(0).AppendChild($xml.CreateTextNode('" + safeTitle + "'));" +
                        "$null=$nodes.Item(1).AppendChild($xml.CreateTextNode('" + safeMessage + "'));" +
                        "$toast=[Windows.UI.Notifications.ToastNotification]::new($xml);" +
                        "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('Roblox MCP Manager').Show($toast);";
                    string encoded = Convert.ToBase64String(Encoding.Unicode.GetBytes(script));
                    Run("powershell.exe", "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -EncodedCommand " + encoded, appDir, 10000);
                }
                catch { }
            });
        }

        private void SendConfig()
        {
            Send(new Dictionary<string, object> {
                ["type"]="config", ["repository"]=GetConfig("repository"), ["address"]=GetConfig("address"),
                ["tunnelClient"]=GetConfig("tunnelClient"), ["profile"]=GetConfig("profile"), ["tunnelId"]=GetConfig("tunnelId"),
                ["antigravityConfig"]=GetConfig("antigravityConfig"), ["claudeConfig"]=GetConfig("claudeConfig"),
                ["hasRuntimeKey"]=!String.IsNullOrWhiteSpace(runtimeApiKeyMemory),
                ["saveRuntimeApiKey"]=GetConfigBool("saveRuntimeApiKey")
            });
        }

        private void SendStatus()
        {
            Task.Run(() => {
                string repo = GetConfig("repository");
                string version = "v?";
                try
                {
                    string package = File.ReadAllText(Path.Combine(repo, "package.json"));
                    var p = json.Deserialize<Dictionary<string, object>>(package);
                    if (p.ContainsKey("version")) version = "v" + Convert.ToString(p["version"]);
                }
                catch { }
                string git = Run("git.exe", "--version", repo, 5000).Out.Replace("git version ", "").Trim();
                string node = Run("node.exe", "--version", repo, 5000).Out.Trim();
                string branch = Run("git.exe", "branch --show-current", repo, 5000).Out.Trim();
                string commit = Run("git.exe", "rev-parse --short=8 HEAD", repo, 5000).Out.Trim();
                bool buildReady = File.Exists(Path.Combine(repo, "dist", "index.js"));
                bool bridgeRunning = IsBridgeHealthy(GetPort(), 300);
                Send(new Dictionary<string, object> {
                    ["type"]="status", ["version"]=version, ["mcpVersion"]=version, ["managerVersion"]="v" + GetInstalledVersion(),
                    ["git"]=git, ["node"]=node, ["branch"]=branch, ["commit"]=commit,
                    ["buildReady"]=buildReady, ["bridgeRunning"]=bridgeRunning, ["bridgeState"]=bridgeState, ["address"]=GetConfig("address")
                });
                Send(new Dictionary<string, object> { ["type"]="bridge", ["running"]=bridgeRunning, ["state"]=(bridgeState == "starting" || bridgeState == "stopping") ? bridgeState : (bridgeRunning ? "running" : "stopped") });
                Send(new Dictionary<string, object> { ["type"]="tunnel", ["running"]=IsConfiguredTunnelRunning() });
            });
        }

        private sealed class UpdateClient : WebClient
        {
            public int TimeoutMs = 20000;
            protected override WebRequest GetWebRequest(Uri address)
            {
                var request = base.GetWebRequest(address);
                request.Timeout = TimeoutMs;
                var http = request as HttpWebRequest;
                if (http != null) http.ReadWriteTimeout = TimeoutMs;
                return request;
            }
        }

        private UpdateClient ReleaseClient(int timeout = 20000)
        {
            ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
            var client = new UpdateClient { TimeoutMs = timeout };
            client.CachePolicy = new System.Net.Cache.RequestCachePolicy(System.Net.Cache.RequestCacheLevel.NoCacheNoStore);
            client.Headers[HttpRequestHeader.UserAgent] = "RobloxMcpManager/" + GetInstalledVersion();
            client.Headers[HttpRequestHeader.Accept] = "application/json";
            client.Headers[HttpRequestHeader.CacheControl] = "no-cache, no-store, max-age=0";
            client.Headers[HttpRequestHeader.Pragma] = "no-cache";
            return client;
        }

        private void SendManagerUpdate(string state, string message, ManagerRelease release = null, double progress = 0)
        {
            Send(new Dictionary<string, object> {
                ["type"] = "managerUpdate", ["state"] = state, ["message"] = message,
                ["installed"] = GetInstalledVersion(), ["latest"] = release == null ? "" : release.Version,
                ["canInstall"] = state == "available" && release != null, ["progress"] = progress
            });
        }

        private bool HasManagerUpdate(ManagerRelease release)
        {
            if (release == null) return false;
            int comparison = ManagerUpdate.CompareVersions(release.Version, GetInstalledVersion());
            if (comparison < 0) return false;
            if (comparison > 0) return true;
            string local = Sha256File(GetManagerExecutablePath());
            return !IsStandaloneHost() && IsSha256(local) && !String.Equals(local, release.Sha256, StringComparison.OrdinalIgnoreCase);
        }

        private async Task CheckManagerUpdateAsync(bool manual = false)
        {
            if (closing || updateInstalling) return;
            if (!manual && managerUpdateChecked && DateTime.UtcNow - updateCheckedAt < TimeSpan.FromMinutes(15)) return;
            if (!await updateGate.WaitAsync(0)) { if (manual) Toast("An app update operation is already running.", "info", "info"); return; }
            try
            {
                SendManagerUpdate("checking", "Checking manager releases...");
                ManagerRelease release = await Task.Run(() => FetchManagerRelease());
                if (closing) return;
                managerRelease = release;
                managerUpdateChecked = true;
                updateCheckedAt = DateTime.UtcNow;
                if (HasManagerUpdate(release))
                {
                    bool newerVersion = IsVersionNewer(release.Version, GetInstalledVersion());
                    bool sameVersionAssetRefresh = !newerVersion;
                    string message = sameVersionAssetRefresh ? "A refreshed v" + release.Version + " app build is available." : "Manager v" + release.Version + " is available.";
                    SendManagerUpdate("available", message, release);
                    string key = release.Version + ":" + release.Sha256;
                    if (manual) Toast(message, "info", "warn", "Update app", "updateManager");
                    else if (lastManagerNotificationKey != key) DeliverUpdateNotification("Roblox MCP Manager update available", message, "Update app", "updateManager");
                    lastManagerNotificationKey = key;
                }
                else
                {
                    lastManagerNotificationKey = "";
                    string message = release == null ? "No published Windows manager build is available." : "Manager v" + GetInstalledVersion() + " is current.";
                    SendManagerUpdate("current", message, release);
                    if (manual) Toast(message, "success", "ok");
                }
            }
            catch (Exception error)
            {
                managerRelease = null;
                managerUpdateChecked = false;
                SendManagerUpdate("error", "App update check failed: " + error.Message);
                if (manual) Toast("Manager update check failed: " + error.Message, "error", "error");
            }
            finally { updateGate.Release(); }
        }

        private ManagerRelease FetchManagerRelease()
        {
            try
            {
                using (var client = ReleaseClient())
                {
                    string url = "https://gitlab.com/api/v4/projects/87649006/releases?per_page=30&manager_check=" + DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                    var releases = new JavaScriptSerializer().Deserialize<Dictionary<string, object>[]>(client.DownloadString(url));
                    ManagerRelease best = null;
                    foreach (var release in releases)
                    {
                        var asset = ManagerUpdate.SelectAsset(release);
                        if (asset == null) continue;
                        string version = ManagerUpdate.NormalizeVersion(Convert.ToString(release["tag_name"]));
                        if (best != null && ManagerUpdate.CompareVersions(version, best.Version) <= 0) continue;
                        string assetUrl = ManagerUpdate.ValidateAssetUrl(Convert.ToString(asset["direct_asset_url"]), version);
                        string digest = asset.ContainsKey("digest") ? Convert.ToString(asset["digest"]) : "";
                        string hash = digest.StartsWith("sha256:", StringComparison.OrdinalIgnoreCase) ? digest.Substring(7).Trim().ToLowerInvariant() : "";
                        if (!IsSha256(hash)) hash = DownloadManagerSha256(assetUrl + ".sha256");
                        long size = asset.ContainsKey("size") ? Convert.ToInt64(asset["size"]) : 0;
                        best = new ManagerRelease(version, assetUrl, hash, size);
                    }
                    return best;
                }
            }
            catch { return CheckManagerUpdateFromPublicRelease(); }
        }

        private ManagerRelease CheckManagerUpdateFromPublicRelease()
        {
            using (var client = ReleaseClient())
            {
                var release = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(client.DownloadString("https://gitlab.com/api/v4/projects/87649006/releases/permalink/latest"));
                var asset = ManagerUpdate.SelectAsset(release);
                if (asset == null) throw new InvalidOperationException("No release with a verified Windows manager asset was found.");
                string version = ManagerUpdate.NormalizeVersion(Convert.ToString(release["tag_name"]));
                string url = ManagerUpdate.ValidateAssetUrl(Convert.ToString(asset["direct_asset_url"]), version);
                return new ManagerRelease(version, url, DownloadManagerSha256(url + ".sha256"), 0);
            }
        }

        private string DownloadManagerSha256(string checksumUrl)
        {
            using (var client = ReleaseClient())
            {
                string text = client.DownloadString(checksumUrl + "?manager_check=" + DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
                string[] parts = text.Split(new[] { ' ', '\t', '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries);
                string hash = parts.Length > 0 ? parts[0].ToLowerInvariant() : "";
                if (!IsSha256(hash)) throw new InvalidOperationException("The manager release checksum is missing or invalid.");
                if (parts.Length > 1 && parts[1].TrimStart('*') != Path.GetFileName(new Uri(checksumUrl).AbsolutePath).Replace(".sha256", "")) throw new InvalidOperationException("The checksum belongs to a different release file.");
                return hash;
            }
        }

        private static bool IsSha256(string value)
        {
            if (String.IsNullOrWhiteSpace(value) || value.Length != 64) return false;
            foreach (char c in value) if (!Uri.IsHexDigit(c)) return false;
            return true;
        }

        private async Task InstallManagerUpdateAsync()
        {
            if (!await updateGate.WaitAsync(0)) { Toast("An app update operation is already running.", "info", "info"); return; }
            updateInstalling = true;
            string download = null;
            try
            {
                string target = GetManagerExecutablePath();
                if (IsStandaloneHost() && String.Equals(Path.GetFullPath(target), Path.GetFullPath(Application.ExecutablePath), StringComparison.OrdinalIgnoreCase)) throw new InvalidOperationException("Open the packaged manager EXE before installing an app update.");
                ManagerRelease release = managerRelease;
                if (release == null || DateTime.UtcNow - updateCheckedAt > TimeSpan.FromMinutes(15)) release = await Task.Run(() => FetchManagerRelease());
                if (!HasManagerUpdate(release)) { SendManagerUpdate("current", "The installed manager is already current.", release); return; }
                if (!IsSha256(release.Sha256)) throw new InvalidOperationException("No verified manager checksum is available.");
                Directory.CreateDirectory(configDir);
                download = Path.Combine(configDir, ".manager-update-" + Guid.NewGuid().ToString("N") + ".exe");
                string staged = download;
                SendManagerUpdate("downloading", "Downloading manager v" + release.Version + "...", release);
                await Task.Run(() => {
                    using (var client = ReleaseClient(120000)) client.DownloadFile(release.Url, staged);
                    var info = new FileInfo(staged);
                    if (!info.Exists || info.Length < 50000 || release.Size > 0 && info.Length != release.Size) throw new InvalidOperationException("The manager download size is invalid.");
                    if (!String.Equals(Sha256File(staged), release.Sha256, StringComparison.OrdinalIgnoreCase)) throw new InvalidOperationException("The manager SHA-256 verification failed.");
                    using (var stream = File.OpenRead(staged)) { if (stream.ReadByte() != 0x4D || stream.ReadByte() != 0x5A) throw new InvalidOperationException("The verified download is not a Windows executable."); }
                });
                string script = Path.Combine(appDir, "manager-update.ps1");
                if (!File.Exists(script)) throw new InvalidOperationException("The packaged update helper is missing.");
                int parentPid = 0;
                Int32.TryParse(Environment.GetEnvironmentVariable("ROBLOX_MCP_MANAGER_PARENT_PID"), out parentPid);
                string planPath = Path.Combine(configDir, ".manager-update-plan-" + Guid.NewGuid().ToString("N") + ".json");
                string backup = target + ".previous-v" + GetInstalledVersion() + "-" + Guid.NewGuid().ToString("N") + ".exe";
                File.WriteAllText(planPath, new JavaScriptSerializer().Serialize(new Dictionary<string, object> {
                    ["target"] = target, ["download"] = download, ["backup"] = backup, ["sha256"] = release.Sha256, ["size"] = release.Size,
                    ["version"] = release.Version, ["hostPid"] = Process.GetCurrentProcess().Id, ["parentPid"] = parentPid, ["report"] = Path.Combine(configDir, "manager-update-result.json"),
                    ["startupReady"] = Path.Combine(configDir, ".manager-startup-" + Guid.NewGuid().ToString("N") + ".ready")
                }), new UTF8Encoding(false));
                string command = "& " + PsQuote(script) + " -PlanPath " + PsQuote(planPath);
                string encoded = Convert.ToBase64String(Encoding.Unicode.GetBytes(command));
                var psi = new ProcessStartInfo("powershell.exe", "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -EncodedCommand " + encoded) { UseShellExecute = false, CreateNoWindow = true };
                Process process = Process.Start(psi);
                if (process == null) throw new InvalidOperationException("The update helper could not start.");
                process.Dispose();
                download = null;
                SendManagerUpdate("installing", "Verified update ready. Restarting manager...", release, 1);
                Close();
            }
            catch (Exception error) { SendManagerUpdate("error", "Manager update failed: " + error.Message); Toast("Manager update failed: " + error.Message, "error", "error"); }
            finally { if (download != null) try { File.Delete(download); } catch { } updateInstalling = false; updateGate.Release(); }
        }

        private void ReportUpdateResult()
        {
            string path = Path.Combine(configDir, "manager-update-result.json");
            if (!File.Exists(path)) return;
            try
            {
                var result = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(File.ReadAllText(path));
                bool success = result.ContainsKey("success") && Convert.ToBoolean(result["success"]);
                Toast(Convert.ToString(result["message"]), success ? "success" : "error", success ? "ok" : "error");
                File.Delete(path);
            }
            catch { }
        }

        private string GetManagerExecutablePath()
        {
            string p = Environment.GetEnvironmentVariable("ROBLOX_MCP_MANAGER_EXE");
            if (!String.IsNullOrWhiteSpace(p) && File.Exists(p)) return p;

            string saved = GetConfig("managerExecutable");
            if (!String.IsNullOrWhiteSpace(saved) && File.Exists(saved)) return saved;

            return Application.ExecutablePath;
        }

        private static bool IsStandaloneHost()
        {
            return String.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("ROBLOX_MCP_MANAGER_EXE"))
                && String.Equals(Path.GetFileName(Application.ExecutablePath), "RobloxMcpManager.Host.exe", StringComparison.OrdinalIgnoreCase);
        }

        private static string PsQuote(string value)
        {
            return "'" + (value ?? "").Replace("'", "''") + "'";
        }

        private string GetInstalledVersion()
        {
            try
            {
                var info = FileVersionInfo.GetVersionInfo(GetManagerExecutablePath());
                if (!String.IsNullOrWhiteSpace(info.ProductVersion)) return ManagerUpdate.NormalizeVersion(info.ProductVersion);
                if (!String.IsNullOrWhiteSpace(info.FileVersion)) return ManagerUpdate.NormalizeVersion(info.FileVersion);
            }
            catch { }
            string env = Environment.GetEnvironmentVariable("ROBLOX_MCP_MANAGER_VERSION");
            try { if (!String.IsNullOrWhiteSpace(env)) return ManagerUpdate.NormalizeVersion(env); } catch { }
            string name = Path.GetFileNameWithoutExtension(GetManagerExecutablePath()) ?? "";
            int marker = name.LastIndexOf("-v", StringComparison.OrdinalIgnoreCase);
            try { if (marker >= 0) return ManagerUpdate.NormalizeVersion(name.Substring(marker + 2)); } catch { }
            return "0.0.0";
        }

        private static bool IsVersionNewer(string candidate, string current)
        {
            return ManagerUpdate.CompareVersions(candidate, current) > 0;
        }

        private static string Sha256File(string path)
        {
            try
            {
                using (var sha = SHA256.Create())
                using (var stream = File.OpenRead(path))
                {
                    byte[] hash = sha.ComputeHash(stream);
                    var sb = new StringBuilder(hash.Length * 2);
                    foreach (byte b in hash) sb.Append(b.ToString("x2"));
                    return sb.ToString();
                }
            }
            catch { return ""; }
        }

        private void MigrateSourceRemote(string repo)
        {
            var remote = Run("git.exe", "remote get-url origin", repo, 5000);
            string url = remote.Out.Trim().TrimEnd('/');
            if (url.EndsWith(".git", StringComparison.OrdinalIgnoreCase)) url = url.Substring(0, url.Length - 4);
            if (String.Equals(url, "https://github.com/ltseverydayyou/roblox-mcp-bridge", StringComparison.OrdinalIgnoreCase)
                || String.Equals(url, "git@github.com:ltseverydayyou/roblox-mcp-bridge", StringComparison.OrdinalIgnoreCase)
                || String.Equals(url, "ssh://git@github.com/ltseverydayyou/roblox-mcp-bridge", StringComparison.OrdinalIgnoreCase))
            {
                var result = Run("git.exe", "remote set-url origin https://gitlab.com/ltseverydayyou/roblox-mcp-bridge.git", repo, 5000);
                if (result.Code != 0) throw new InvalidOperationException("Could not migrate the MCP source remote to GitLab: " + CleanError(result));
            }
        }

        private async Task CheckSourceAsync(bool notify)
        {
            string repo = GetConfig("repository");
            SendSource("Checking origin/main...", "Contacting GitLab and comparing revisions", "busy", "CHECKING", 0.08, true, "Checking...", "checkSource");
            await Task.Run(() => {
                try { MigrateSourceRemote(repo); }
                catch (Exception error) { SendSource("Could not update the source remote.", error.Message, "bad", "CHECK FAILED", 0, false, "Retry", "checkSource"); return; }
                var fetch = Run("git.exe", "fetch --quiet origin main", repo, 30000);
                if (fetch.Code != 0)
                {
                    SendSource("Could not verify the MCP source.", CleanError(fetch), "bad", "CHECK FAILED", 0, false, "Retry", "checkSource");
                    if (notify) Toast("MCP source check failed", "error", "error");
                    return;
                }
                string local = Run("git.exe", "rev-parse --short=8 HEAD", repo, 5000).Out.Trim();
                string remote = Run("git.exe", "rev-parse --short=8 FETCH_HEAD", repo, 5000).Out.Trim();
                string countsText = Run("git.exe", "rev-list --left-right --count HEAD...FETCH_HEAD", repo, 5000).Out.Trim();
                string[] counts = countsText.Split(new[] {' ', '\t'}, StringSplitOptions.RemoveEmptyEntries);
                int ahead = counts.Length > 0 ? ParseInt(counts[0]) : 0;
                int behind = counts.Length > 1 ? ParseInt(counts[1]) : 0;
                string tree = String.IsNullOrWhiteSpace(Run("git.exe", "status --porcelain", repo, 5000).Out) ? "Clean" : "Modified";
                if (behind > 0)
                {
                    string detail = behind + " remote commit" + (behind == 1 ? "" : "s") + " available" + (ahead > 0 ? "; " + ahead + " local-only" : "");
                    SendSource("A newer MCP source is available.", detail, "warn", "UPDATE AVAILABLE", .18, false, "Update MCP", "updateSource", local, remote, tree);
                    if (notify && !String.Equals(lastSourceNotificationKey, remote, StringComparison.OrdinalIgnoreCase))
                    {
                        lastSourceNotificationKey = remote;
                        DeliverUpdateNotification(
                            "MCP source update available",
                            behind + " new commit" + (behind == 1 ? "" : "s") + " available on origin/main.",
                            "Update MCP",
                            "updateSource");
                    }
                }
                else
                {
                    lastSourceNotificationKey = "";
                    string detail = ahead > 0 ? "No remote update; " + ahead + " local-only commit" + (ahead == 1 ? "" : "s") : "origin/main matches your installed checkout";
                    SendSource("MCP source is already up to date.", detail, "good", "UP TO DATE", 1, false, "Check again", "checkSource", local, remote, tree);
                }
            });
        }

        private async Task UpdateSourceAsync()
        {
            string repo = GetConfig("repository");
            SendSource("Updating MCP source...", "Downloading source from origin/main", "busy", "UPDATING", .18, true, "Updating...", "updateSource");
            await Task.Run(() => {
                try { MigrateSourceRemote(repo); }
                catch (Exception error) { SendSource("Could not update the source remote.", error.Message, "bad", "UPDATE FAILED", 0, false, "Retry", "checkSource"); return; }
                var pull = Run("git.exe", "pull --ff-only origin main", repo, 60000);
                if (pull.Code != 0) { SendSource("MCP update failed.", CleanError(pull), "bad", "UPDATE FAILED", 0, false, "Retry", "checkSource"); Toast("MCP source update failed", "error", "error"); return; }
                SendSource("Updating MCP source...", "Source downloaded; rebuilding bridge", "busy", "BUILDING", .62, true, "Building...", "updateSource");
                string updater = Path.Combine(repo, "scripts", "install-harnesses.mjs");
                string updateArgs = Quote(updater) + " --update --yes --plain --server-root " + Quote(repo);
                updateArgs += HarnessConfigArgs();
                var build = Run("node.exe", updateArgs, repo, 180000);
                if (build.Code != 0) { SendSource("MCP rebuild failed.", CleanError(build), "bad", "BUILD FAILED", .62, false, "Retry", "checkSource"); Toast("MCP rebuild failed", "error", "error"); return; }
                SendSource("MCP update complete.", "Source downloaded and bridge build refreshed", "good", "UPDATED", 1, false, "Check again", "checkSource");
                Toast("MCP source updated successfully", "success", "ok");
                SendStatus();
                _ = CheckSourceAsync(false);
            });
        }

        private void SendSource(string title, string detail, string state, string badge, double progress, bool disabled, string actionText, string action, string local = null, string remote = null, string tree = null)
        {
            var d = new Dictionary<string, object> { ["type"]="source", ["title"]=title, ["detail"]=detail, ["state"]=state, ["badge"]=badge, ["progress"]=progress, ["disabled"]=disabled, ["actionText"]=actionText, ["action"]=action };
            if (local != null) d["local"] = local; if (remote != null) d["remote"] = remote; if (tree != null) d["tree"] = tree;
            Send(d);
        }

        private void AttachBridgeToKillOnCloseJob(Process process)
        {
            if (process == null) return;
            CloseBridgeJob();
            IntPtr job = CreateJobObject(IntPtr.Zero, null);
            if (job == IntPtr.Zero) return;

            int size = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
            IntPtr infoPtr = Marshal.AllocHGlobal(size);
            try
            {
                var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
                info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                Marshal.StructureToPtr(info, infoPtr, false);
                if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, infoPtr, (uint)size) ||
                    !AssignProcessToJobObject(job, process.Handle))
                {
                    CloseHandle(job);
                    return;
                }
                bridgeJob = job;
            }
            finally
            {
                Marshal.FreeHGlobal(infoPtr);
            }
        }

        private void CloseBridgeJob()
        {
            IntPtr job = bridgeJob;
            bridgeJob = IntPtr.Zero;
            if (job != IntPtr.Zero)
            {
                try { CloseHandle(job); } catch { }
            }
        }

        private void StopBridgeProcessTree()
        {
            int port = GetPort();
            int pid = 0;
            try
            {
                if (bridgeProcess != null && !bridgeProcess.HasExited) pid = bridgeProcess.Id;
            }
            catch { }

            if (pid > 0)
                Run("taskkill.exe", "/PID " + pid + " /T /F", GetConfig("repository"), 10000);

            CloseBridgeJob();

            try
            {
                if (bridgeProcess != null)
                {
                    if (!bridgeProcess.HasExited) bridgeProcess.WaitForExit(3000);
                    DetachBridgeProcess(bridgeProcess);
                    bridgeProcess.Dispose();
                }
            }
            catch { }
            bridgeProcess = null;

            string script = "$c=Get-NetTCPConnection -State Listen -LocalPort " + port + " -ErrorAction SilentlyContinue; foreach($x in $c){$p=Get-CimInstance Win32_Process -Filter ('ProcessId='+$x.OwningProcess) -ErrorAction SilentlyContinue; if($p -and $p.Name -eq 'node.exe' -and $p.CommandLine -match 'dist[\\/]index\\.js'){Stop-Process -Id $x.OwningProcess -Force -ErrorAction SilentlyContinue}}";
            Run("powershell.exe", "-NoProfile -ExecutionPolicy Bypass -Command " + Quote(script), GetConfig("repository"), 10000);
        }

        private async Task CopyLoaderAsync()
        {
            try
            {
                string repo = GetConfig("repository"), address = GetConfig("address");
                string script = Path.Combine(repo, "scripts", "export-loader.mjs");
                string loader = await Task.Run(() => {
                    if (File.Exists(script))
                    {
                        var result = Run("node.exe", Quote(script) + " --address " + Quote(address), repo, 10000);
                        if (result.Code == 0 && result.Out.Contains("MCP_AutoReconnect")) return result.Out;
                    }
                    string path = Path.Combine(appDir, "loader.luau");
                    if (!File.Exists(path)) throw new InvalidOperationException("The shared loader is missing. Repair the app installation.");
                    string source = File.ReadAllText(path, Encoding.UTF8);
                    Uri uri;
                    string candidate = address.Contains("://") ? address : "http://" + address;
                    if (!Uri.TryCreate(candidate, UriKind.Absolute, out uri) || (uri.Scheme != "http" && uri.Scheme != "https") || uri.AbsolutePath != "/" || !String.IsNullOrEmpty(uri.Query) || !String.IsNullOrEmpty(uri.Fragment) || !String.IsNullOrEmpty(uri.UserInfo)) throw new InvalidOperationException("Enter a host/IP and port in Setup.");
                    string host = uri.Host == "localhost" ? "127.0.0.1" : uri.Host;
                    string port = uri.IsDefaultPort ? "16384" : uri.Port.ToString();
                    string first = "getgenv().BridgeURL = " + new JavaScriptSerializer().Serialize(host + ":" + port);
                    int newline = source.IndexOf('\n');
                    if (newline < 0) throw new InvalidOperationException("The packaged shared loader is invalid.");
                    return first + source.Substring(newline);
                });
                Clipboard.SetText(loader);
                Toast("Current Roblox loader copied to clipboard", "success", "ok");
            }
            catch (Exception error) { Toast("Could not copy loader: " + error.Message, "error", "error"); }
        }

        private void OpenDashboard() { OpenExternal("http://" + GetConfig("address") + "/"); }
        private void OpenExternal(string url) { try { Process.Start(url); } catch { } }

        private void BrowseRepository()
        {
            using (var d = new FolderBrowserDialog()) { d.SelectedPath = Directory.Exists(GetConfig("repository")) ? GetConfig("repository") : Environment.GetFolderPath(Environment.SpecialFolder.UserProfile); if (d.ShowDialog(this) == DialogResult.OK) Send(new Dictionary<string, object>{{"type","path"},{"target","repository"},{"value",d.SelectedPath}}); }
        }
        private void BrowseTunnel()
        {
            using (var d = new OpenFileDialog()) { d.Filter="Tunnel client (tunnel-client.exe)|tunnel-client.exe|Executables (*.exe)|*.exe"; if (File.Exists(GetConfig("tunnelClient"))) d.FileName=GetConfig("tunnelClient"); if (d.ShowDialog(this)==DialogResult.OK) Send(new Dictionary<string, object>{{"type","path"},{"target","tunnel"},{"value",d.FileName}}); }
        }

        private void BrowseAntigravityConfig()
        {
            using (var d = new SaveFileDialog())
            {
                d.Filter = "JSON config (mcp_config.json)|mcp_config.json|JSON files (*.json)|*.json|All files (*.*)|*.*";
                d.FileName = "mcp_config.json";
                string current = GetConfig("antigravityConfig");
                if (!String.IsNullOrWhiteSpace(current))
                {
                    string directory = Path.GetDirectoryName(current);
                    if (!String.IsNullOrWhiteSpace(directory) && Directory.Exists(directory)) d.InitialDirectory = directory;
                    string name = Path.GetFileName(current);
                    if (!String.IsNullOrWhiteSpace(name)) d.FileName = name;
                }
                if (d.ShowDialog(this) == DialogResult.OK)
                {
                    config["antigravityConfig"] = d.FileName;
                    SaveConfig();
                    SendConfig();
                    _ = ApplyAntigravityConfigAsync();
                }
            }
        }

        private void BrowseClaudeConfig()
        {
            using (var d = new SaveFileDialog())
            {
                d.Filter = "JSON config (claude_desktop_config.json)|claude_desktop_config.json|JSON files (*.json)|*.json|All files (*.*)|*.*";
                d.FileName = "claude_desktop_config.json";
                string current = GetConfig("claudeConfig");
                if (!String.IsNullOrWhiteSpace(current))
                {
                    string directory = Path.GetDirectoryName(current);
                    if (!String.IsNullOrWhiteSpace(directory) && Directory.Exists(directory)) d.InitialDirectory = directory;
                    string name = Path.GetFileName(current);
                    if (!String.IsNullOrWhiteSpace(name)) d.FileName = name;
                }
                if (d.ShowDialog(this) == DialogResult.OK)
                {
                    config["claudeConfig"] = d.FileName;
                    SaveConfig();
                    SendConfig();
                    _ = ApplyClaudeConfigAsync();
                }
            }
        }

        private string HarnessConfigArgs()
        {
            var ids = new List<string>();
            string args = "";
            string antigravityConfig = GetConfig("antigravityConfig");
            if (!String.IsNullOrWhiteSpace(antigravityConfig)) { ids.Add("antigravity"); args += " --antigravity-config " + Quote(antigravityConfig); }
            string claudeConfig = GetConfig("claudeConfig");
            if (!String.IsNullOrWhiteSpace(claudeConfig)) { ids.Add("claude-desktop"); args += " --claude-config " + Quote(claudeConfig); }
            return ids.Count == 0 ? "" : " --harness " + String.Join(",", ids.ToArray()) + args;
        }

        private async Task ApplyClaudeConfigAsync()
        {
            string configPath = GetConfig("claudeConfig");
            if (String.IsNullOrWhiteSpace(configPath)) return;
            string repo = GetConfig("repository");
            string installer = Path.Combine(repo, "scripts", "install-harnesses.mjs");
            string serverEntry = Path.Combine(repo, "dist", "index.js");
            if (!File.Exists(installer) || !File.Exists(serverEntry))
            {
                Toast("Claude path saved. Build or repair the MCP before applying its config.", "info", "info");
                return;
            }
            await Task.Run(() => {
                string args = Quote(installer)
                    + " --yes --plain --no-manager --server-root " + Quote(repo)
                    + " --configure-harness claude-desktop --claude-config " + Quote(configPath);
                var result = Run("node.exe", args, repo, 30000);
                if (result.Code != 0)
                    Toast("Claude MCP config update failed: " + CleanError(result), "error", "error");
                else
                    Toast("Claude MCP config updated with this bridge's dist/index.js", "success", "ok");
            });
        }

        private void SaveConfigValuesFromMessage(Dictionary<string, object> msg)
        {
            foreach (string k in new[] {"repository","address","tunnelClient","profile","tunnelId","antigravityConfig","claudeConfig"})
                if (msg.ContainsKey(k)) config[k] = Convert.ToString(msg[k]);
            SaveConfig();
            SendConfig();
        }

        private void SaveConfigFromMessage(Dictionary<string, object> msg)
        {
            SaveConfigValuesFromMessage(msg);
            SendStatus(); _ = CheckSourceAsync(true); Toast("Manager configuration saved", "success", "ok");
            _ = ApplyAntigravityConfigAsync();
            _ = ApplyClaudeConfigAsync();
            _ = ApplyTunnelProfileAsync();
        }

        private async Task ApplyAntigravityConfigAsync()
        {
            string configPath = GetConfig("antigravityConfig");
            if (String.IsNullOrWhiteSpace(configPath)) return;
            string repo = GetConfig("repository");
            string installer = Path.Combine(repo, "scripts", "install-harnesses.mjs");
            string serverEntry = Path.Combine(repo, "dist", "index.js");
            if (!File.Exists(installer) || !File.Exists(serverEntry))
            {
                Toast("Antigravity path saved. Build or repair the MCP before applying its config.", "info", "info");
                return;
            }
            await Task.Run(() => {
                string args = Quote(installer)
                    + " --yes --plain --no-manager --server-root " + Quote(repo)
                    + " --configure-harness antigravity --antigravity-config " + Quote(configPath);
                var result = Run("node.exe", args, repo, 30000);
                if (result.Code != 0)
                    Toast("Antigravity MCP config update failed: " + CleanError(result), "error", "error");
                else
                    Toast("Antigravity MCP config updated with this bridge's dist/index.js", "success", "ok");
            });
        }

        private async Task ApplyTunnelProfileAsync()
        {
            string tunnelId = GetConfig("tunnelId");
            if (String.IsNullOrWhiteSpace(tunnelId)) return;

            string repo = GetConfig("repository");
            string script = Path.Combine(repo, "scripts", "setup-chatgpt-tunnel.ps1");
            string executable = GetConfig("tunnelClient");
            if (!File.Exists(executable))
            {
                Toast("Tunnel settings saved. Install tunnel-client before the profile can be written.", "info", "info");
                return;
            }
            if (!File.Exists(script))
            {
                Toast("Tunnel settings saved, but setup-chatgpt-tunnel.ps1 is missing from the selected repository.", "error", "error");
                return;
            }

            string profileDirectory = GetTunnelProfileDirectory();
            Directory.CreateDirectory(profileDirectory);
            Toast("Applying tunnel-client profile...", "info", "info");
            await Task.Run(() => {
                string args = "-NoProfile -ExecutionPolicy Bypass -File " + Quote(script)
                    + " -SkipProjectSetup -NoPathPrompts -NoStartPrompt -ConfigureOnly"
                    + " -RepositoryDirectory " + Quote(repo)
                    + " -TunnelClientExecutable " + Quote(executable)
                    + " -TunnelProfileDirectory " + Quote(profileDirectory)
                    + " -BridgeAddress " + Quote(GetConfig("address"))
                    + " -ProfileName " + Quote(GetConfig("profile"))
                    + " -TunnelId " + Quote(tunnelId);
                var result = Run("powershell.exe", args, repo, 60000);
                if (result.Code != 0)
                {
                    Toast("Tunnel profile update failed: " + CleanError(result), "error", "error");
                    return;
                }
                string profilePath = GetTunnelProfilePath();
                if (!File.Exists(profilePath))
                {
                    Toast("Tunnel profile command completed, but no YAML was found in " + profileDirectory, "error", "error");
                    return;
                }
                Toast("Tunnel profile saved: " + profilePath, "success", "ok");
            });
        }

        private static int NodeMajorVersion(string value)
        {
            if (String.IsNullOrWhiteSpace(value)) return 0;
            string text = value.Trim();
            if (text.StartsWith("v", StringComparison.OrdinalIgnoreCase)) text = text.Substring(1);
            int dot = text.IndexOf('.');
            if (dot >= 0) text = text.Substring(0, dot);
            int major;
            return Int32.TryParse(text, out major) ? major : 0;
        }

        private async Task InstallNodeAsync()
        {
            Toast("Checking the latest Node.js LTS release...", "info", "info");
            await Task.Run(() => {
                try
                {
                    RefreshProcessPath();
                    var current = Run("node.exe", "--version", Environment.CurrentDirectory, 5000);
                    bool nodePresent = current.Code == 0;
                    bool usableBefore = nodePresent && NodeMajorVersion(current.Out) >= 18;
                    string args = nodePresent
                        ? "upgrade --id OpenJS.NodeJS.LTS -e --source winget --accept-source-agreements --accept-package-agreements --silent"
                        : "install --id OpenJS.NodeJS.LTS -e --source winget --accept-source-agreements --accept-package-agreements --silent";
                    var result = Run("winget.exe", args, Environment.CurrentDirectory, 180000);
                    RefreshProcessPath();
                    var verified = Run("node.exe", "--version", Environment.CurrentDirectory, 5000);
                    int major = NodeMajorVersion(verified.Out);
                    if (verified.Code != 0 || major < 18)
                    {
                        string detail = result.Code == 0 ? "Node.js 18 or newer was not available after installation." : CleanError(result);
                        Toast("Node.js installation failed: " + detail, "error", "error");
                        return;
                    }
                    if (result.Code != 0 && usableBefore)
                        Toast("Node.js " + verified.Out.Trim() + " is already usable; winget did not apply a newer LTS build.", "info", "info");
                    else
                        Toast("Node.js " + verified.Out.Trim() + " is ready", "success", "ok");
                    SendStatus();
                }
                catch (Exception ex) { Toast("Node.js installation failed: " + ex.Message, "error", "error"); }
            });
        }

        private async Task InstallRepairAsync()
        {
            Toast("Checking Windows prerequisites and repairing the MCP...", "info", "info");
            await Task.Run(() => {
                try
                {
                    RefreshProcessPath();
                    if (Run("git.exe", "--version", Environment.CurrentDirectory, 5000).Code != 0)
                    {
                        Toast("Git is missing. Installing Git with Windows Package Manager...", "info", "info");
                        var gitInstall = Run("winget.exe", "install --id Git.Git -e --source winget --accept-source-agreements --accept-package-agreements --silent", Environment.CurrentDirectory, 180000);
                        if (gitInstall.Code != 0) { Toast("Git installation failed: " + CleanError(gitInstall), "error", "error"); return; }
                        RefreshProcessPath();
                    }
                    var nodeCheck = Run("node.exe", "--version", Environment.CurrentDirectory, 5000);
                    if (nodeCheck.Code != 0 || NodeMajorVersion(nodeCheck.Out) < 18)
                    {
                        Toast("Node.js 18+ is missing. Installing the latest Node.js LTS with Windows Package Manager...", "info", "info");
                        var nodeInstall = Run("winget.exe", "install --id OpenJS.NodeJS.LTS -e --source winget --accept-source-agreements --accept-package-agreements --silent", Environment.CurrentDirectory, 180000);
                        if (nodeInstall.Code != 0) { Toast("Node.js installation failed: " + CleanError(nodeInstall), "error", "error"); return; }
                        RefreshProcessPath();
                    }

                    string repo = GetConfig("repository");
                    if (!File.Exists(Path.Combine(repo, "package.json")))
                    {
                        string parent = Path.GetDirectoryName(repo);
                        if (String.IsNullOrWhiteSpace(parent)) throw new InvalidOperationException("The repository path is invalid.");
                        Directory.CreateDirectory(parent);
                        if (Directory.Exists(repo) && Directory.GetFileSystemEntries(repo).Length > 0) throw new InvalidOperationException("The selected repository folder is not empty and is not a Roblox MCP checkout.");
                        if (Directory.Exists(repo)) Directory.Delete(repo, true);
                        Toast("Cloning the Roblox MCP repository...", "info", "info");
                        var clone = Run("git.exe", "clone https://gitlab.com/ltseverydayyou/roblox-mcp-bridge.git " + Quote(repo), parent, 180000);
                        if (clone.Code != 0) { Toast("Repository clone failed: " + CleanError(clone), "error", "error"); return; }
                    }
                    string installer = Path.Combine(repo, "scripts", "install-harnesses.mjs");
                    if (!File.Exists(installer)) { Toast("MCP installer script is missing. Re-clone or repair the repository first.", "error", "error"); return; }
                    Toast("Installing dependencies and rebuilding the MCP...", "info", "info");
                    string installArgs = Quote(installer) + " --yes --plain --no-manager --server-root " + Quote(repo);
                    installArgs += HarnessConfigArgs();
                    var install = Run("node.exe", installArgs, repo, 180000);
                    if (install.Code != 0) { Toast("MCP install / repair failed: " + CleanError(install), "error", "error"); return; }
                    Toast("MCP dependencies and build are ready", "success", "ok");
                    SendStatus();
                    _ = CheckSourceAsync(false);
                }
                catch (Exception ex) { Toast(ex.Message, "error", "error"); }
            });
        }

        private async Task InstallTunnelClientAsync()
        {
            string repo = GetConfig("repository");
            string script = Path.Combine(repo, "scripts", "install-tunnel-client.ps1");
            if (!File.Exists(script)) { Toast("Install or repair the MCP repository first.", "error", "warn"); return; }
            Toast("Downloading and verifying OpenAI tunnel-client...", "info", "info");
            await Task.Run(() => {
                string installDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "OpenAI", "TunnelClient");
                var result = Run("powershell.exe", "-NoProfile -ExecutionPolicy Bypass -File " + Quote(script) + " -InstallDirectory " + Quote(installDir), repo, 180000);
                if (result.Code != 0) { Toast("Tunnel client installation failed: " + CleanError(result), "error", "error"); return; }
                string exe = Path.Combine(installDir, "tunnel-client.exe");
                if (!File.Exists(exe)) { Toast("Tunnel installer completed but tunnel-client.exe was not found.", "error", "error"); return; }
                config["tunnelClient"] = exe;
                SaveConfig();
                SendConfig();
                Toast("OpenAI tunnel client is ready", "success", "ok");
            });
            if (File.Exists(GetConfig("tunnelClient")) && !String.IsNullOrWhiteSpace(GetConfig("tunnelId")))
                await ApplyTunnelProfileAsync();
        }

        private void RestartAsAdministrator()
        {
            try
            {
                var psi = new ProcessStartInfo(GetManagerExecutablePath()) { UseShellExecute = true, Verb = "runas" };
                Process.Start(psi);
                Close();
            }
            catch (Exception ex) { Toast("Could not restart as administrator: " + ex.Message, "error", "error"); }
        }

        private static void RefreshProcessPath()
        {
            string machine = Environment.GetEnvironmentVariable("Path", EnvironmentVariableTarget.Machine) ?? "";
            string user = Environment.GetEnvironmentVariable("Path", EnvironmentVariableTarget.User) ?? "";
            Environment.SetEnvironmentVariable("Path", machine + ";" + user, EnvironmentVariableTarget.Process);
        }

        private string GetTunnelProfileDirectory()
        {
            string executable = GetConfig("tunnelClient");
            string directory = String.IsNullOrWhiteSpace(executable) ? "" : Path.GetDirectoryName(executable);
            if (String.IsNullOrWhiteSpace(directory))
                directory = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "OpenAI", "TunnelClient");
            return Path.GetFullPath(directory);
        }

        private string GetTunnelProfilePath()
        {
            string directory = GetTunnelProfileDirectory();
            string profile = GetConfig("profile");
            string yaml = Path.Combine(directory, profile + ".yaml");
            if (File.Exists(yaml)) return yaml;
            string yml = Path.Combine(directory, profile + ".yml");
            return File.Exists(yml) ? yml : yaml;
        }

        private bool TryGetConfiguredTunnelHealthPort(out int port)
        {
            port = 0;
            try
            {
                string profilePath = GetTunnelProfilePath();
                if (!File.Exists(profilePath)) return false;
                foreach (string raw in File.ReadAllLines(profilePath))
                {
                    string line = raw.Trim();
                    if (!line.StartsWith("listen_addr:", StringComparison.OrdinalIgnoreCase)) continue;
                    string value = line.Substring("listen_addr:".Length).Trim().Trim('"');
                    int colon = value.LastIndexOf(':');
                    return colon >= 0 && Int32.TryParse(value.Substring(colon + 1), out port) && port > 0;
                }
            }
            catch { }
            return false;
        }

        private bool IsConfiguredTunnelRunning()
        {
            try
            {
                if (tunnelProcess != null && !tunnelProcess.HasExited) return true;
            }
            catch { }

            int port;
            if (!TryGetConfiguredTunnelHealthPort(out port)) return false;
            try
            {
                var request = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + port + "/readyz");
                request.Method = "GET";
                request.Timeout = 700;
                request.ReadWriteTimeout = 700;
                request.Proxy = null;
                using (var response = (HttpWebResponse)request.GetResponse())
                using (var reader = new StreamReader(response.GetResponseStream()))
                {
                    return response.StatusCode == HttpStatusCode.OK && String.Equals(reader.ReadToEnd().Trim(), "ready", StringComparison.OrdinalIgnoreCase);
                }
            }
            catch { return false; }
        }

        private async Task StartTunnelAsync(Dictionary<string, object> msg)
        {
            SaveConfigValuesFromMessage(msg);
            RefreshProcessPath();
            if (IsConfiguredTunnelRunning())
            {
                Send(new Dictionary<string,object>{{"type","tunnel"},{"running",true}});
                Send(new Dictionary<string,object>{{"type","tunnelLog"},{"line","Tunnel is already running for the configured profile; reusing the existing instance."}});
                Toast("ChatGPT tunnel is already running", "success", "ok");
                return;
            }
            int configuredTunnelPort;
            if (TryGetConfiguredTunnelHealthPort(out configuredTunnelPort) && IsPortOpen(configuredTunnelPort, 180))
            {
                Send(new Dictionary<string,object>{{"type","tunnel"},{"running",false}});
                Send(new Dictionary<string,object>{{"type","tunnelLog"},{"line","The configured tunnel port " + configuredTunnelPort + " is already occupied, but its health endpoint is not ready. A duplicate tunnel was not started."}});
                Toast("Tunnel port " + configuredTunnelPort + " is already occupied by an unhealthy or stale process.", "error", "error");
                return;
            }
            string exe=GetConfig("tunnelClient"); if(!File.Exists(exe)){Toast("tunnel-client.exe was not found","error","error");return;}
            if(!File.Exists(GetTunnelProfilePath())){Toast("Tunnel profile YAML is missing. Save configuration or configure the tunnel first.","error","warn");return;}
            string key=runtimeApiKeyMemory; string profile=GetConfig("profile");
            if(String.IsNullOrWhiteSpace(key)){Toast("Enter the runtime API key in Setup first","error","warn");return;}
            await Task.Run(()=>{
                try {
                    var psi=new ProcessStartInfo(exe,"run --profile-dir "+Quote(GetTunnelProfileDirectory())+" --profile "+Quote(profile)){WorkingDirectory=GetConfig("repository"),UseShellExecute=false,CreateNoWindow=true,RedirectStandardOutput=true,RedirectStandardError=true};
                    psi.EnvironmentVariables["CONTROL_PLANE_API_KEY"]=key;
                    tunnelProcess=new Process{StartInfo=psi,EnableRaisingEvents=true};
                    tunnelProcess.OutputDataReceived+=(s,e)=>{if(!String.IsNullOrWhiteSpace(e.Data))Send(new Dictionary<string,object>{{"type","tunnelLog"},{"line",e.Data.Replace(key,"[redacted]")}});};
                    tunnelProcess.ErrorDataReceived+=(s,e)=>{if(!String.IsNullOrWhiteSpace(e.Data))Send(new Dictionary<string,object>{{"type","tunnelLog"},{"line","ERROR: "+e.Data.Replace(key,"[redacted]")}});};
                    tunnelProcess.Exited+=(s,e)=>{Send(new Dictionary<string,object>{{"type","tunnel"},{"running",false}});Send(new Dictionary<string,object>{{"type","tunnelLog"},{"line","Tunnel exited with code "+tunnelProcess.ExitCode}});};
                    tunnelProcess.Start(); tunnelProcess.BeginOutputReadLine(); tunnelProcess.BeginErrorReadLine();
                    Send(new Dictionary<string,object>{{"type","tunnel"},{"running",true}}); Toast("ChatGPT tunnel started","success","ok");
                } catch(Exception ex){Toast(ex.Message,"error","error");}
            });
        }

        private void TryStopTunnel()
        {
            try { if(tunnelProcess!=null&&!tunnelProcess.HasExited){tunnelProcess.Kill();tunnelProcess.WaitForExit(3000);} } catch { }
            bool stillRunning = IsConfiguredTunnelRunning();
            Send(new Dictionary<string,object>{{"type","tunnel"},{"running",stillRunning}});
            if (!closing)
            {
                if (stillRunning) Toast("The configured tunnel is running outside this manager, so it was left running.","info","warn");
                else Toast("ChatGPT tunnel stopped","success","ok");
            }
        }

        private async Task ConfigureTunnelAsync(Dictionary<string, object> msg)
        {
            SaveConfigValuesFromMessage(msg);
            string repo=GetConfig("repository"), script=Path.Combine(repo,"scripts","setup-chatgpt-tunnel.ps1");
            if(!File.Exists(script)){Toast("Tunnel setup script is missing","error","error");return;}
            if(String.IsNullOrWhiteSpace(GetConfig("tunnelId"))){Toast("Enter a tunnel ID in Setup first","error","warn");return;}
            string key=runtimeApiKeyMemory;
            if(String.IsNullOrWhiteSpace(key)){Toast("Enter the runtime API key in Setup first","error","warn");return;}
            Toast("Configuring ChatGPT tunnel profile...","info","info");
            await Task.Run(()=>{
                string args="-NoProfile -ExecutionPolicy Bypass -File "+Quote(script)+" -SkipProjectSetup -NoPathPrompts -NoStartPrompt -RepositoryDirectory "+Quote(repo)+" -TunnelClientExecutable "+Quote(GetConfig("tunnelClient"))+" -TunnelProfileDirectory "+Quote(GetTunnelProfileDirectory())+" -BridgeAddress "+Quote(GetConfig("address"))+" -ProfileName "+Quote(GetConfig("profile"))+" -TunnelId "+Quote(GetConfig("tunnelId"));
                var env=new Dictionary<string,string>{{"CONTROL_PLANE_API_KEY",key}}; var r=Run("powershell.exe",args,repo,120000,env); if(r.Code!=0)Toast("Tunnel configuration failed: "+CleanError(r).Replace(key,"[redacted]"),"error","error");else Toast("ChatGPT tunnel profile configured","success","ok");
            });
        }

        private int GetPort()
        {
            string a=GetConfig("address"); int i=a.LastIndexOf(':'); int p; return i>=0&&Int32.TryParse(a.Substring(i+1),out p)?p:16384;
        }
        private static bool IsPortOpen(int port,int timeout)
        {
            try { using(var c=new TcpClient()){var ar=c.BeginConnect("127.0.0.1",port,null,null);bool ok=ar.AsyncWaitHandle.WaitOne(timeout);if(!ok)return false;c.EndConnect(ar);return true;} } catch{return false;}
        }
        private static int ParseInt(string s){int x;return Int32.TryParse(s,out x)?x:0;}
        private static string Quote(string s){return "\""+(s??"").Replace("\"","\\\"")+"\"";}
        private static string CleanError(ProcResult r){string s=String.IsNullOrWhiteSpace(r.Error)?r.Out:r.Error;return String.IsNullOrWhiteSpace(s)?"No output returned":s.Trim();}

        private static ProcResult Run(string file, string args, string cwd, int timeout, Dictionary<string, string> env = null)
        {
            var result = new ProcResult();
            try
            {
                var psi = new ProcessStartInfo(file, args) { WorkingDirectory = String.IsNullOrWhiteSpace(cwd) ? Environment.CurrentDirectory : cwd, UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true };
                if (env != null) foreach (var entry in env) psi.EnvironmentVariables[entry.Key] = entry.Value;
                using (var process = new Process { StartInfo = psi })
                {
                    process.Start();
                    Task<string> stdout = process.StandardOutput.ReadToEndAsync(), stderr = process.StandardError.ReadToEndAsync();
                    if (!process.WaitForExit(timeout)) { try { process.Kill(); } catch { } result.Code = -1; result.Error = "Operation timed out"; }
                    else result.Code = process.ExitCode;
                    Task.WaitAll(new Task[] { stdout, stderr }, 5000);
                    if (stdout.Status == TaskStatus.RanToCompletion) result.Out = stdout.Result;
                    if (stderr.Status == TaskStatus.RanToCompletion && result.Code != -1) result.Error = stderr.Result;
                }
            }
            catch (Exception error) { result.Code = -1; result.Error = error.Message; }
            return result;
        }
    }

    internal static class Program
    {
        [STAThread]
        private static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new ManagerForm());
        }
    }
}
