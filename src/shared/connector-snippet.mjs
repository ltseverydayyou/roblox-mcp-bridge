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
loadstring(game:HttpGet("http://" .. getgenv().BridgeURL .. "/script.luau"))()`;
}
