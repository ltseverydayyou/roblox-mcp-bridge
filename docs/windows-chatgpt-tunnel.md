# Complete Windows and ChatGPT tunnel setup

This guide reproduces the working Windows setup using the official OpenAI `tunnel-client`. Use placeholders only—never put a real runtime API key in a command, script, Git commit, screenshot, issue, or shared conversation.

## What you need

- Windows 10 or 11
- Git
- Node.js 18 or newer
- A compatible Roblox executor such as Potassium
- An OpenAI tunnel created for the correct ChatGPT workspace
- A restricted OpenAI Platform Runtime API key with **Tunnels Read + Use**

The tunnel ID identifies the connection. `tunnel-client doctor` and `run` use the restricted runtime credential. The Windows manager reuses credentials already saved with Windows encryption. In **Setup**, enter the tunnel ID and paste the restricted **Runtime API key**, then select **Save configuration**. Check **Remember with Windows encryption** to save it with DPAPI. An unchecked replacement lasts for the session and leaves the previous encrypted key intact. Leave the field blank for reuse. The manager still supports CONTROL_PLANE_API_KEY at launch.

## 1. Install Git

Open PowerShell and check whether Git is available:

```powershell
git --version
```

If PowerShell says `git is not recognized`, install it with Windows Package Manager:

```powershell
winget install --id Git.Git -e --source winget
```

Close every PowerShell window after installation, open a new one, and run `git --version` again. If `winget` is unavailable, use the official [Git for Windows installer](https://git-scm.com/download/win).

## 2. Clone the repository

Run these commands only after `git --version` succeeds:

```powershell
Set-Location $env:USERPROFILE
git clone https://github.com/ltseverydayyou/roblox-mcp-bridge.git
Set-Location .\roblox-mcp-bridge
```

If the clone command fails, the repository folder is not created. Do not run `cd`/`Set-Location .\roblox-mcp-bridge` until the clone finishes successfully.

## 3. Run the complete first-time setup

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\setup-chatgpt-tunnel.ps1
```

The script:

1. Validates the detected MCP repository and opens a folder picker if you want to use another checkout.
2. Lets you choose `localhost:16384` or a trusted LAN/VPN IP and port.
3. Confirms Node.js 18 or newer is installed.
4. Runs the repository's plain installer so you can build the MCP server and install the executor autoexec loader.
5. Lets you browse for an existing `tunnel-client.exe` or choose its installation folder.
6. Downloads the latest official Windows `tunnel-client` release when needed, selects AMD64 or ARM64, and verifies OpenAI's published checksum.
7. Prompts for the tunnel ID.
8. Creates the `roblox-executor` profile and optionally generates Roblox MCP Manager `.exe`.
9. Prompts for the runtime API key with hidden input, runs `doctor --explain`, and offers to start the tunnel runtime.

The runtime API key is never passed on the command line, printed, or written to the repository/profile by these scripts. It exists only in the setup process environment long enough for `doctor` or `run` and is cleared or restored afterward.

For the no-terminal path, download `RobloxMcpManager.exe` from the latest GitHub release and click **INSTALL ALL REQUIRED**. It can install Git/Node.js, clone and build the MCP, install the optional tunnel client, and display administrator/network failures. Its tunnel ID and runtime-key fields are optional; the runtime key is masked, memory-only, and never saved.

OpenAI's documented connection path is ChatGPT **Settings → Security and login → Developer mode**, followed by **ChatGPT Plugins → + → Tunnel**. Plugin surfaces also exist in supported Codex experiences, so “ChatGPT Classic” is not a formal requirement. If a Codex/Worker view is confusing during connection creation, use the normal Chat/Plugins surface.

If the repository is already built and the autoexec loader is installed:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\setup-chatgpt-tunnel.ps1 -SkipProjectSetup
```

To redownload and verify the newest tunnel-client release:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\setup-chatgpt-tunnel.ps1 -SkipProjectSetup -UpdateTunnelClient
```

Known paths can be supplied without picker dialogs. This still prompts securely for the tunnel ID and runtime key:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\setup-chatgpt-tunnel.ps1 `
  -RepositoryDirectory "D:\MCP\roblox-mcp-bridge" `
  -TunnelClientExecutable "D:\OpenAI Tunnel\tunnel-client.exe" `
  -BridgeAddress "192.168.1.25:16384" `
  -CreateManager `
  -ManagerOutputDirectory "D:\Roblox MCP Manager" `
  -NoPathPrompts
```

## 4. Roblox installer choices

The repository installer is interactive. For the setup used by this guide:

- Select any local AI harnesses you also want, or press Enter if none are needed.
- Choose the same-computer connection when Roblox and tunnel-client run on this PC.
- Pull updates if desired.
- Ollama semantic indexing is optional.
- Install the autoexec loader when your executor is detected.

The completed build is `dist\index.js`. The tunnel profile launches it automatically; do not separately run `node dist/index.js` while the same profile is active.

## 5. Connect Roblox

Start Roblox, join a game, and inject the executor. If autoexec does not load the connector, run:

```lua
getgenv().BridgeURL = "127.0.0.1:16384"
getgenv().DisableWebSocket = false
getgenv().MCP_AutoReconnect = true

local env = getgenv()
if type(env.MCP_Connector) == "table" and env.MCP_Connector.Running then return end
local boot = env.MCP_Loader
if type(boot) == "thread" and coroutine.status(boot) ~= "dead" then return end
boot = coroutine.running()
env.MCP_Loader = boot
local delay = 1

while env.MCP_AutoReconnect and env.MCP_Loader == boot do
    local ok, src = pcall(function()
        return game:HttpGet("http://" .. env.BridgeURL .. "/script.luau")
    end)
    local fn
    if ok and type(src) == "string" and src ~= "" then
        local compiled, chunk = pcall(loadstring, src)
        if compiled then fn = chunk end
    end
    if type(fn) == "function" and pcall(fn) then
        if env.MCP_Loader == boot then env.MCP_Loader = nil end
        return
    end
    task.wait(delay)
    delay = math.min(10, delay * 2)
end

if env.MCP_Loader == boot then env.MCP_Loader = nil end
```

The copied loader silently retries download, compilation, and initialization failures with a delay of 1–10 seconds, without printing, warning, or showing notifications. The connector reconnects automatically and falls back to HTTP if WebSocket fails. `DisableWebSocket = false` prefers WebSocket and permits fallback; `true` forces HTTP. Connector status appears through [Nameless Admin notifications](https://ltseverydayyou.github.io/Nameless-Admin/NamelessAdminNotifications.lua), and `get-connector-state` reports the selected transport and fallback reason. Notification loading and UI failures do not interrupt the connection or write to the console. Changing the flag while connected triggers a reconnect. Saved loaders with the old reconnect loop still work; they wait for the same connector without starting another transport. Set `getgenv().MCP_AutoReconnect = false` to stop it.


Open the bridge dashboard:

```text
http://localhost:16384/
```

It should show the connected Roblox client.

## 6. Connect ChatGPT

Keep the PowerShell window running `tunnel-client` open.

1. Open ChatGPT settings.
2. Enable Developer mode if required.
3. Open **Connectors**, **Apps**, or **Plugins**.
4. Add or refresh the Roblox MCP connection.
5. Choose **Connection: Tunnel**.
6. Select or paste the same `tunnel_...` ID.
7. Choose **Authentication: None** if MCP authentication is requested for this local stdio profile.
8. Attach the app to a new conversation.

Test with:

```text
Use Roblox MCP Bridge to list connected Roblox clients.
```

Use a separate tunnel ID if Roblox Studio MCP and this executor MCP must remain available at the same time.

## 7. Start it after restarting Windows

From the repository folder:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-chatgpt-tunnel.ps1
```

The script prompts for the runtime API key with hidden input and keeps the tunnel in the foreground. Add `-Doctor` to validate the profile before starting:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-chatgpt-tunnel.ps1 -Doctor
```

If the tunnel executable is stored outside the default folder:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-chatgpt-tunnel.ps1 `
  -TunnelClientExecutable "D:\OpenAI Tunnel\tunnel-client.exe"
```

Then open Roblox, join a game, and inject the executor.

## Troubleshooting order

The tunnel runtime prints a local operator URL. Check:

1. `/readyz`
2. `/ui#overview`
3. `/ui#logs`
4. `http://localhost:16384/`

The tunnel must report ready, the MCP process must be ready, and the Roblox dashboard must show a client before ChatGPT can successfully call executor tools.

## Download only

To download and checksum-verify `tunnel-client.exe` without creating a profile:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\install-tunnel-client.ps1
```

The default destination is `%LOCALAPPDATA%\OpenAI\tunnel-client`. Pass `-AddToPath` only if you want the installer to modify your user `PATH`.

## Official references

- [OpenAI tunnel-client releases](https://github.com/openai/tunnel-client/releases/latest)
- [OpenAI tunnel-client end-user guide](https://github.com/openai/tunnel-client/blob/master/docs/end-user-guide.md)
- [OpenAI tunnel-client onboarding](https://github.com/openai/tunnel-client/blob/master/docs/onboarding.md)
