export const DEFAULT_BRIDGE_URL = "localhost:16384";
export const SERVER_PORT = 16384;

export function normalizeBridgeUrl(value) {
  const trimmed = String(value || "").trim().replace(/\/+$/, "");
  if (!trimmed) return DEFAULT_BRIDGE_URL;
  const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  try {
    const url = new URL(withProtocol);
    if (!url.port) url.port = String(SERVER_PORT);
    return `${url.hostname}:${url.port}`;
  } catch {
    return DEFAULT_BRIDGE_URL;
  }
}

export function buildLoaderSnippet(bridgeUrl = DEFAULT_BRIDGE_URL) {
  const normalized = normalizeBridgeUrl(bridgeUrl);
  const loaderAddress = normalized === DEFAULT_BRIDGE_URL ? "127.0.0.1:16384" : normalized;
  return `getgenv().BridgeURL = "${loaderAddress}"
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
    local fn, err
    if ok and type(src) == "string" and src ~= "" then
        fn, err = loadstring(src)
    end
    if fn then
        local ran, msg = pcall(fn)
        if ran then
            if env.MCP_Loader == boot then env.MCP_Loader = nil end
            return
        end
        warn("[Roblox MCP] Connector initialization failed; retrying: " .. tostring(msg))
    else
        warn("[Roblox MCP] Connector download or compile failed; retrying: " .. tostring(err or src))
    end
    task.wait(delay)
    delay = math.min(10, delay * 2)
end

if env.MCP_Loader == boot then env.MCP_Loader = nil end`;
}
