using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Threading;
using System.Threading.Tasks;

namespace RobloxMcpWebManager
{
    internal sealed partial class ManagerForm
    {
        private readonly string repo;
        private readonly int port;
        private Process bridgeProcess;
        private bool closing;
        private string runtimeApiKeyMemory = "";
        public int Launches;
        public int Stops;
        public readonly List<string> Errors = new List<string>();
        public ManagerForm(string root, int value) { repo = root; port = value; }
        private string GetConfig(string name) { return name == "repository" ? repo : "localhost:" + port; }
        private int GetPort() { return port; }
        private static string Quote(string value) { return "\"" + value.Replace("\"", "\\\"") + "\""; }
        private static void RefreshProcessPath() { }
        private static bool IsPortOpen(int port, int timeout)
        {
            try { using (var client = new TcpClient()) { var task = client.ConnectAsync("127.0.0.1", port); return task.Wait(timeout) && client.Connected; } }
            catch { return false; }
        }
        private void Send(Dictionary<string, object> value) { }
        private void Toast(string text, string level, string kind) { if (level == "error") lock (Errors) Errors.Add(text); }
        private void AttachBridgeToKillOnCloseJob(Process value) { Interlocked.Increment(ref Launches); }
        private void StopBridgeProcessTree()
        {
            var process = bridgeProcess;
            if (process == null) return;
            if (!process.HasExited) process.Kill();
            process.WaitForExit(3000);
            DetachBridgeProcess(process);
            process.Dispose();
            bridgeProcess = null;
            Interlocked.Increment(ref Stops);
        }
        public Task Start() { return StartBridgeAsync(); }
        public Task Stop() { return StopBridgeAsync(true); }
        public string State { get { return bridgeState; } }
        public string Output { get { return BridgeFailure(); } }
        public void Timeout(int value) { bridgeStartupTimeout = value; }
    }

    internal static class BridgeLifecycleHarness
    {
        private static string root;
        private static string fixture;
        private static int FreePort()
        {
            var server = new TcpListener(IPAddress.Loopback, 0);
            server.Start();
            int value = ((IPEndPoint)server.LocalEndpoint).Port;
            server.Stop();
            return value;
        }
        private static string Repo(string name)
        {
            string path = Path.Combine(root, name);
            Directory.CreateDirectory(Path.Combine(path, "dist"));
            File.Copy(fixture, Path.Combine(path, "dist", "index.js"), true);
            return path;
        }
        private static void Check(bool value, string error) { if (!value) throw new Exception(error); }
        private static async Task Run()
        {
            var slow = new ManagerForm(Repo("slow"), FreePort());
            try
            {
                var calls = new Task[20];
                for (int i = 0; i < calls.Length; i++) calls[i] = slow.Start();
                await Task.WhenAll(calls);
                Check(slow.State == "running", "Slow startup failed: " + slow.Output);
                Check(slow.Launches == 1 && slow.Errors.Count == 0, "Repeated starts spawned duplicates or false errors");
                await slow.Start();
                Check(slow.Launches == 1, "Running bridge was started again");
                Console.WriteLine("PASS delayed startup and twenty repeated clicks");
            }
            finally { await slow.Stop(); }

            var cancel = new ManagerForm(Repo("cancel"), FreePort());
            var pending = cancel.Start();
            await Task.Delay(250);
            await cancel.Stop();
            await pending;
            Check(cancel.State == "stopped" && cancel.Errors.Count == 0, "Cancel left a process or reported a failure");
            Console.WriteLine("PASS cancel during startup");

            var fail = new ManagerForm(Repo("exit"), FreePort());
            await fail.Start();
            Check(fail.State == "failed" && fail.Output.Contains("MISSING_TEST_DEPENDENCY") && fail.Stops == 1, "Early exit was not captured or cleaned up");
            Console.WriteLine("PASS early process exit and stderr diagnostics");

            var timeout = new ManagerForm(Repo("timeout"), FreePort());
            timeout.Timeout(600);
            await timeout.Start();
            Check(timeout.State == "failed" && timeout.Stops == 1, "Startup timeout leaked its child process");
            Console.WriteLine("PASS startup timeout cleanup");

            int port = FreePort();
            string foreignRepo = Repo("foreign");
            var psi = new ProcessStartInfo("node.exe", "\"" + Path.Combine(foreignRepo, "dist", "index.js") + "\"") {
                WorkingDirectory = foreignRepo, UseShellExecute = false, CreateNoWindow = true
            };
            psi.EnvironmentVariables["ROBLOX_MCP_PORT"] = port.ToString();
            psi.EnvironmentVariables["ROBLOX_MCP_HTTP"] = "true";
            using (var foreign = Process.Start(psi))
            {
                try
                {
                    bool listening = false;
                    for (int i = 0; i < 40 && !listening; i++)
                    {
                        try { using (var client = new TcpClient()) { await client.ConnectAsync("127.0.0.1", port); listening = true; } }
                        catch { await Task.Delay(50); }
                    }
                    Check(listening, "Foreign fixture did not start");
                    var blocked = new ManagerForm(foreignRepo, port);
                    await blocked.Start();
                    Check(blocked.State == "failed" && blocked.Launches == 0 && !foreign.HasExited, "A foreign listener was accepted or terminated");
                    Console.WriteLine("PASS unrelated occupied port");
                }
                finally { if (!foreign.HasExited) foreign.Kill(); foreign.WaitForExit(3000); }
            }
        }
        private static int Main(string[] args)
        {
            fixture = Path.GetFullPath(args[0]);
            root = Path.Combine(Path.GetTempPath(), "BridgeLifecycleTest-" + Guid.NewGuid().ToString("N"));
            try { Run().GetAwaiter().GetResult(); return 0; }
            catch (Exception error) { Console.Error.WriteLine(error); return 1; }
            finally { try { Directory.Delete(root, true); } catch { } }
        }
    }
}
