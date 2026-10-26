using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

namespace RobloxMcpWebManager
{
    internal sealed partial class ManagerForm
    {
        private readonly SemaphoreSlim bridgeGate = new SemaphoreSlim(1, 1);
        private readonly object bridgeLogLock = new object();
        private readonly Queue<string> bridgeOutput = new Queue<string>();
        private CancellationTokenSource bridgeCancel;
        private volatile string bridgeState = "stopped";
        private int bridgeStartupTimeout = 30000;

        private static string FindBridgeRepository()
        {
            string docs = Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments);
            string home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            foreach (string path in new[] {
                Path.Combine(docs, "GitLab", "roblox-mcp-bridge"),
                Path.Combine(docs, "GitHub", "roblox-mcp-bridge"),
                Path.Combine(home, "roblox-mcp-bridge")
            })
                if (File.Exists(Path.Combine(path, "package.json"))) return path;
            return Path.Combine(docs, "GitLab", "roblox-mcp-bridge");
        }

        private static bool IsBridgeHealthy(int port, int timeout)
        {
            try
            {
                var req = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + port + "/api/status");
                req.Proxy = null;
                req.Timeout = timeout;
                req.ReadWriteTimeout = timeout;
                req.KeepAlive = false;
                using (var response = (HttpWebResponse)req.GetResponse())
                using (var stream = new StreamReader(response.GetResponseStream()))
                {
                    if (response.StatusCode != HttpStatusCode.OK) return false;
                    char[] buffer = new char[65536];
                    int count = 0, read;
                    while (count < buffer.Length && (read = stream.Read(buffer, count, buffer.Length - count)) > 0) count += read;
                    if (count == buffer.Length) return false;
                    var data = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(new string(buffer, 0, count));
                    return data != null && data.ContainsKey("startedAt") && data.ContainsKey("clientCount")
                        && data.ContainsKey("role") && String.Equals(Convert.ToString(data["role"]), "Primary", StringComparison.OrdinalIgnoreCase);
                }
            }
            catch { return false; }
        }

        private void SendBridgeState(string state, string detail = "")
        {
            bridgeState = state;
            Send(new Dictionary<string, object> {
                ["type"] = "bridge", ["state"] = state, ["running"] = state == "running",
                ["busy"] = state == "starting" || state == "stopping", ["detail"] = detail
            });
        }

        private void LogBridge(string line)
        {
            if (String.IsNullOrWhiteSpace(line) || closing) return;
            string key = runtimeApiKeyMemory;
            if (!String.IsNullOrEmpty(key)) line = line.Replace(key, "[redacted]");
            if (line.Length > 2000) line = line.Substring(0, 2000);
            lock (bridgeLogLock)
            {
                bridgeOutput.Enqueue(line);
                while (bridgeOutput.Count > 100) bridgeOutput.Dequeue();
            }
            Send(new Dictionary<string, object> { ["type"] = "bridgeLog", ["line"] = line });
        }

        private string BridgeFailure()
        {
            lock (bridgeLogLock)
            {
                string[] lines = bridgeOutput.ToArray();
                int first = Math.Max(0, lines.Length - 6);
                return String.Join(Environment.NewLine, lines, first, lines.Length - first);
            }
        }

        private void OnBridgeOutput(object sender, DataReceivedEventArgs e) { LogBridge(e.Data); }

        private void OnBridgeExit(object sender, EventArgs e)
        {
            if (closing || !Object.ReferenceEquals(sender, bridgeProcess) || bridgeState != "running") return;
            LogBridge("The bridge process exited. Check the output above for the reason.");
            SendBridgeState("failed", "Bridge stopped unexpectedly. See Manager activity.");
            Toast("Bridge stopped unexpectedly. See Manager activity for details.", "error", "error");
        }

        private void DetachBridgeProcess(Process process)
        {
            if (process == null) return;
            process.Exited -= OnBridgeExit;
            process.OutputDataReceived -= OnBridgeOutput;
            process.ErrorDataReceived -= OnBridgeOutput;
            try { process.CancelOutputRead(); } catch { }
            try { process.CancelErrorRead(); } catch { }
        }

        private async Task StartBridgeAsync()
        {
            if (closing) return;
            if (!bridgeGate.Wait(0))
            {
                Send(new Dictionary<string, object> { ["type"] = "bridge", ["state"] = bridgeState, ["running"] = bridgeState == "running", ["detail"] = "Finishing the current bridge action." });
                return;
            }
            var cancel = new CancellationTokenSource();
            bridgeCancel = cancel;
            bool launched = false;
            try
            {
                SendBridgeState("starting", "Checking the bridge...");
                int port = GetPort();
                string repo = GetConfig("repository");
                string entry = Path.Combine(repo, "dist", "index.js");
                if (await Task.Run(() => IsBridgeHealthy(port, 400)))
                {
                    SendBridgeState("running", "Bridge is ready.");
                    return;
                }
                cancel.Token.ThrowIfCancellationRequested();
                if (IsPortOpen(port, 180))
                    throw new InvalidOperationException("Port " + port + " is used by another app. Choose another port in Setup.");
                if (!File.Exists(entry))
                    throw new InvalidOperationException("The bridge build is missing. Use Install / repair in Setup first.");
                RefreshProcessPath();
                lock (bridgeLogLock) bridgeOutput.Clear();
                if (bridgeProcess != null) StopBridgeProcessTree();
                cancel.Token.ThrowIfCancellationRequested();
                var psi = new ProcessStartInfo("node.exe", Quote(entry)) {
                    WorkingDirectory = repo, UseShellExecute = false, CreateNoWindow = true,
                    RedirectStandardOutput = true, RedirectStandardError = true
                };
                psi.EnvironmentVariables["ROBLOX_MCP_HOST"] = GetConfig("address").StartsWith("localhost", StringComparison.OrdinalIgnoreCase) ? "127.0.0.1" : "0.0.0.0";
                psi.EnvironmentVariables["ROBLOX_MCP_PORT"] = port.ToString();
                psi.EnvironmentVariables["ROBLOX_MCP_HTTP"] = "true";
                var process = new Process { StartInfo = psi, EnableRaisingEvents = true };
                process.OutputDataReceived += OnBridgeOutput;
                process.ErrorDataReceived += OnBridgeOutput;
                process.Exited += OnBridgeExit;
                bridgeProcess = process;
                if (!process.Start()) throw new InvalidOperationException("Node.js could not start the bridge.");
                launched = true;
                AttachBridgeToKillOnCloseJob(process);
                process.BeginOutputReadLine();
                process.BeginErrorReadLine();
                LogBridge("Starting bridge on port " + port + "...");
                var timer = Stopwatch.StartNew();
                long nextProgress = 1000;
                while (timer.ElapsedMilliseconds < bridgeStartupTimeout)
                {
                    cancel.Token.ThrowIfCancellationRequested();
                    if (process.HasExited)
                    {
                        process.WaitForExit();
                        string reason = BridgeFailure();
                        throw new InvalidOperationException("Bridge exited with code " + process.ExitCode + "." + (reason.Length == 0 ? "" : Environment.NewLine + reason));
                    }
                    if (await Task.Run(() => IsBridgeHealthy(port, 350)))
                    {
                        cancel.Token.ThrowIfCancellationRequested();
                        SendBridgeState("running", "Bridge is ready.");
                        Toast("Bridge started", "success", "ok");
                        return;
                    }
                    if (timer.ElapsedMilliseconds >= nextProgress)
                    {
                        SendBridgeState("starting", "Starting bridge... " + (timer.ElapsedMilliseconds / 1000) + "s. No need to click again.");
                        nextProgress += 1000;
                    }
                    await Task.Delay(200, cancel.Token);
                }
                throw new TimeoutException("The bridge did not become ready within 30 seconds. See Manager activity for its output.");
            }
            catch (OperationCanceledException)
            {
                if (launched) await Task.Run(() => StopBridgeProcessTree());
                SendBridgeState("stopped", "Startup canceled.");
            }
            catch (Exception error)
            {
                if (launched) await Task.Run(() => StopBridgeProcessTree());
                LogBridge(error.Message);
                SendBridgeState("failed", "Could not start the bridge. See Manager activity.");
                Toast("Could not start the bridge: " + error.Message.Split(new[] { '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries)[0], "error", "error");
            }
            finally
            {
                bridgeCancel = null;
                cancel.Dispose();
                bridgeGate.Release();
            }
        }

        private async Task StopBridgeAsync(bool quiet)
        {
            var cancel = bridgeCancel;
            if (cancel != null) try { cancel.Cancel(); } catch (ObjectDisposedException) { }
            await bridgeGate.WaitAsync();
            try
            {
                SendBridgeState("stopping", "Stopping bridge...");
                await Task.Run(() => StopBridgeProcessTree());
                SendBridgeState("stopped", "Bridge stopped.");
                if (!quiet) Toast("Bridge stopped", "success", "ok");
            }
            catch (Exception error)
            {
                SendBridgeState("failed", error.Message);
                if (!quiet) Toast(error.Message, "error", "error");
            }
            finally { bridgeGate.Release(); }
        }

        private async Task ReloadBridgeAsync()
        {
            await StopBridgeAsync(true);
            if (!closing) await StartBridgeAsync();
        }
    }
}
