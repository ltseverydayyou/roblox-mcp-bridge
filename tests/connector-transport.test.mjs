import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { buildLoaderSnippet } from "../src/shared/connector-snippet.mjs";

const bin = process.env.LUAU_BIN || "luau";
const available = !spawnSync(bin, ["--help"], { stdio: "ignore" }).error;

test("connector owns reconnects and legacy flag resets cannot create another owner", { skip: !available }, () => {
  const source = readFileSync(new URL("../connector.luau", import.meta.url), "utf8");
  const header = source.slice(0, source.indexOf("local function RunConnector()"));
  const notifier = source.slice(source.indexOf("local Notices, Notifs, NoticeRetry"), source.indexOf("local function BridgeRequest("));
  const transport = source.slice(source.indexOf("local BaseBridge ="), source.indexOf("--// Ratelimiter")).replace(notifier, "");
  const start = source.indexOf("    local sender = task.spawn(");
  const supervisor = source.slice(start, source.indexOf("\nend\n\nlocal ok, err = pcall(RunConnector)", start));
  const boot = header + "\nlocal function RunConnector()\n" + transport + `
local Bridge = CreateBridge()
Owner.Bridge = Bridge
Owner.Cleanup = function() if Owner.MapTask then pcall(task.cancel, Owner.MapTask) end end
local ActiveBridge, ScriptSourceUploadClientId, HasStartedMapping
Bridge:BindToType("count", function() return "ok" end)
Bridge.Ready = true
` + supervisor + "\nend\n" + source.slice(source.indexOf("local ok, err = pcall(RunConnector)"));
  const legacy = `getgenv().BridgeURL = "127.0.0.1:16384"
getgenv().DisableWebSocket = false
if getgenv().MCP_AutoReconnect then return end
getgenv().MCP_AutoReconnect = true
while getgenv().MCP_AutoReconnect do
    local Success, Source = pcall(function() return game:HttpGet("http://" .. getgenv().BridgeURL .. "/script.luau") end)
    if not Success or type(Source) ~= "string" or Source == "" then task.wait(2) continue end
    local Bridge, CompileError = loadstring(Source)
    if not Bridge then task.wait(2) continue end
    getgenv().MCP_Loaded = false
    local Ran, RuntimeError = pcall(Bridge)
    if not Ran then end
    getgenv().MCP_Loaded = false
    task.wait(2)
end`;
  const harness = String.raw`
local time = 0
local queue, cancelled = {}, {}
local task = {}
local function resume(thread, ...)
    if cancelled[thread] then return end
    local ok, delay = coroutine.resume(thread, ...)
    assert(ok, tostring(delay))
    if coroutine.status(thread) ~= "dead" then table.insert(queue, { thread = thread, wake = time + (delay or 0.01) }) end
end
function task.spawn(fn, ...)
    local thread = coroutine.create(fn)
    resume(thread, ...)
    return thread
end
function task.defer(fn, ...)
    local args = table.pack(...)
    local thread = coroutine.create(function() fn(table.unpack(args, 1, args.n)) end)
    table.insert(queue, { thread = thread, wake = time })
    return thread
end
function task.wait(delay) return coroutine.yield(delay or 0.01) end
function task.cancel(thread) cancelled[thread] = true end
local os = { clock = function() return time end }
local function signal()
    local obj = { links = {} }
    function obj:Connect(fn)
        local link = { Connected = true, fn = fn }
        function link:Disconnect() self.Connected = false end
        table.insert(self.links, link)
        return link
    end
    function obj:Fire(...)
        for _, link in self.links do if link.Connected then task.spawn(link.fn, ...) end end
    end
    function obj:Count()
        local n = 0
        for _, link in self.links do if link.Connected then n += 1 end end
        return n
    end
    return obj
end
local Env = { MCP_AutoReconnect = true }
local Owner = { Running = true }
Env.MCP_Connector = Owner
local function getgenv() return Env end
local BridgeURL = "localhost:16384"
local encoded, serial = {}, 0
local HttpService = {}
function HttpService:JSONEncode(data)
    serial += 1
    local key = "json" .. tostring(serial)
    encoded[key] = table.clone(data)
    return key
end
function HttpService:JSONDecode(body)
    assert(encoded[body], "invalid JSON")
    return table.clone(encoded[body])
end
local guid = 0
local function GenerateSessionGuid() guid += 1 return "guid-" .. tostring(guid) end
local function GetRegistrationInfo() return { type = "register", sessionId = "session", ready = false } end
local function GetResponseStatus(value) return value and tonumber(value.StatusCode or value.status_code or value.status or value.Status) end
local function GetResponseBody(value) return value and (value.Body or value.body) end
local function SerializeData(value) return value end
local function SanitizeForOutput(value) return value end
local function LuaEncode(value) return tostring(value) end
local DateTime = { now = function() return { UnixTimestampMillis = time * 1000 } end }
local reqFn, wsFn
local function ExecutorRequest(options) return reqFn(options) end
local function WebSocketConnect(url) return wsFn(url) end
local notices = {}
local function Notify(message) table.insert(notices, message) end
local function warn() error("unexpected console warning") end
local function print() error("unexpected console output") end
` + transport + String.raw`
local current, socket, requests
local function fixture()
    if current then current:StopTransport() end
    Env.MCP_AutoReconnect = true
    Env.DisableWebSocket = false
    Owner.Running = true
    Env.MCP_Connector = Owner
    requests = {}
    reqFn = function(options)
        table.insert(requests, options)
        if options.Url:find("/register", 1, true) then
            local info = HttpService:JSONDecode(options.Body)
            assert(info.ready == true)
            assert(info.transportId ~= nil)
            return { StatusCode = 200, Body = HttpService:JSONEncode({ clientId = "client" }) }
        elseif options.Url:find("/poll", 1, true) then
            assert(options.Url:find("waitMs=1500", 1, true))
            task.wait(1.5)
            return { StatusCode = 204, Body = "" }
        end
        return { StatusCode = 200, Body = "OK" }
    end
    socket = { OnMessage = signal(), OnClose = signal(), closed = 0, sent = {} }
    function socket:Send(text)
        local data = HttpService:JSONDecode(text)
        table.insert(self.sent, data)
        if data.type == "register" then
            assert(self.OnMessage:Count() == 1 and self.OnClose:Count() == 1, "registration sent before handlers")
            self.OnMessage:Fire(HttpService:JSONEncode({ type = "registered", clientId = "client" }))
        elseif data.type == "heartbeat" then
            self.OnMessage:Fire(HttpService:JSONEncode({ type = "heartbeat-ack" }))
        end
    end
    function socket:Close() self.closed += 1 self.OnClose:Fire() end
    wsFn = function() return socket end
    current = CreateBridge()
    current.Ready = true
    current:BindToType("count", function() return "ok" end)
    return current, socket
end

local passed, finished = 0, false
task.spawn(function()
    local bridge, ws = fixture()
    bridge:Connect()
    assert(bridge.Transport == "ws" and bridge.ClientId == "client")
    assert(ws.sent[1].supportedTools[1] == "count")
    local oldEpoch = bridge.Epoch
    ws.OnMessage:Fire("malformed")
    assert(bridge.Connected)
    ws.OnClose:Fire()
    bridge:WaitForDisconnect()
    assert(bridge.HttpOnly)
    bridge:Connect()
    assert(bridge.Transport == "http" and bridge.ClientId == "client")
    assert(ws.OnMessage:Count() == 0 and ws.OnClose:Count() == 0 and ws.closed == 1)
    bridge:Receive({ type = "registered", clientId = "stale" }, oldEpoch)
    assert(bridge.ClientId == "client")
    passed += 1

    bridge = fixture()
    wsFn = function() error("unsupported executor socket") end
    local start = time
    bridge:Connect()
    assert(bridge.Transport == "http" and bridge.HttpOnly and time - start < 1)
    passed += 1

    bridge, ws = fixture()
    wsFn = function() return { Close = function() ws.closed += 1 end } end
    bridge:Connect()
    assert(bridge.Transport == "http" and ws.closed == 1)
    passed += 1

    bridge, ws = fixture()
    wsFn = function() task.wait(10) return ws end
    start = time
    bridge:Connect()
    assert(bridge.Transport == "http" and time - start < 6)
    task.wait(6)
    assert(ws.closed == 1 and bridge.Transport == "http" and bridge.WebSocket == nil)
    passed += 1

    bridge, ws = fixture()
    ws.Send = function() end
    start = time
    bridge:Connect()
    assert(bridge.Transport == "http" and bridge.HttpOnly and time - start < 6)
    assert(ws.closed == 1 and ws.OnMessage:Count() == 0)
    passed += 1

    bridge, ws = fixture()
    bridge:Connect()
    ws.Send = function() end
    start = time
    bridge:WaitForDisconnect()
    assert(not bridge.Connected and bridge.HttpOnly and time - start < 17)
    bridge:Connect()
    assert(bridge.Transport == "http")
    passed += 1

    bridge, ws = fixture()
    bridge:Connect()
    bridge:QueueResponse({ id = "reply", output = "done" })
    ws.Send = function() error("native Send failed") end
    bridge:FlushResponse()
    assert(not bridge.Connected and bridge.Outbox.reply)
    bridge:WaitForDisconnect()
    bridge:Connect()
    bridge:FlushResponse()
    assert(bridge.Transport == "http" and bridge.Outbox.reply == nil)
    assert(HttpService:JSONDecode(requests[#requests].Body).id == "reply")
    passed += 1

    bridge = fixture()
    Env.DisableWebSocket = true
    local baseReq = reqFn
    local failed = 0
    reqFn = function(options)
        if options.Url:find("/respond", 1, true) and failed < 1 then failed += 1 error("HTTP response failed") end
        return baseReq(options)
    end
    bridge:Connect()
    bridge:QueueResponse({ id = "http-reply", output = "done" })
    bridge:FlushResponse()
    assert(bridge.Outbox["http-reply"])
    bridge:FlushResponse()
    assert(bridge.Outbox["http-reply"] == nil)
    passed += 1

    bridge = fixture()
    Env.DisableWebSocket = true
    baseReq = reqFn
    local missing = true
    reqFn = function(options)
        if options.Url:find("/poll", 1, true) and missing then
            task.wait(0.1)
            return { StatusCode = 404 }
        end
        if options.Url:find("/register", 1, true) and not missing then
            return { StatusCode = 200, Body = HttpService:JSONEncode({ clientId = "replacement" }) }
        end
        return baseReq(options)
    end
    bridge:Connect()
    task.wait(0.3)
    assert(not bridge.Connected)
    missing = false
    bridge:QueueResponse({ id = "preserved", output = "done", clientId = "client" })
    bridge:Connect()
    bridge:FlushResponse()
    assert(bridge.ClientId == "replacement")
    assert(HttpService:JSONDecode(requests[#requests].Body).clientId == "replacement")
    passed += 1

    bridge = fixture()
    Env.DisableWebSocket = true
    baseReq = reqFn
    reqFn = function(options)
        if options.Url:find("/poll", 1, true) then return { StatusCode = 200, Body = "invalid" } end
        return baseReq(options)
    end
    bridge:Connect()
    task.wait(3)
    assert(not bridge.Connected)
    passed += 1

    bridge = fixture()
    Env.DisableWebSocket = true
    baseReq = reqFn
    reqFn = function(options)
        if options.Url:find("/poll", 1, true) then task.wait(100) return { StatusCode = 204 } end
        return baseReq(options)
    end
    bridge:Connect()
    task.wait(22)
    assert(not bridge.Connected)
    passed += 1

    bridge = fixture()
    bridge:Connect()
    local runs = 0
    bridge:BindToType("count", function() runs += 1 task.wait(0.2) return "ok" end)
    local data = { id = "once", type = "count" }
    bridge:Receive(data, bridge.Epoch)
    bridge:Receive(data, bridge.Epoch)
    task.wait(0.4)
    assert(runs == 1 and bridge.Replies.once)
    bridge:StopTransport()
    bridge.HttpOnly = true
    bridge:Connect()
    bridge:Receive(data, bridge.Epoch)
    task.wait(0.1)
    assert(runs == 1 and #bridge.OutOrder == 1)
    passed += 1

    bridge, ws = fixture()
    bridge:Connect()
    Env.DisableWebSocket = true
    bridge:WaitForDisconnect()
    assert(not bridge.Connected and not bridge.HttpOnly)
    bridge:Connect()
    assert(bridge.Transport == "http" and bridge.WsOff == true and not bridge.Fallback)
    Env.DisableWebSocket = false
    bridge:WaitForDisconnect()
    bridge:Connect()
    assert(bridge.Transport == "ws" and bridge.WsOff == false and not bridge.Fallback)
    passed += 1

    bridge, ws = fixture()
    local socketApi = WebSocketConnect
    WebSocketConnect = nil
    bridge:Connect()
    assert(bridge.Transport == "http" and bridge.Fallback == "Executor WebSocket API unavailable")
    WebSocketConnect = socketApi
    passed += 1

    Env.MCP_Loaded = false
    Env.Boots = 0
    local entry = assert(loadstring(HEADER .. "\ngetgenv().Boots += 1"))
    setfenv(entry, setmetatable({ getgenv = getgenv }, { __index = getfenv() }))
    entry()
    assert(Env.MCP_Connector == Owner and Env.MCP_Loaded == true and Env.Boots == 0)
    Env.MCP_AutoReconnect = false
    assert(not bridge:IsRunning())
    bridge:StopTransport()
    assert(bridge.PollThread == nil and #bridge.Links == 0)
    passed += 1

    bridge, ws = fixture()
    local fresh = { DisableInitialScriptDecompMapping = true }
    local downloads = 0
    local game = {}
    function game:HttpGet() downloads += 1 return BOOT end
    local bootEnv = setmetatable({
        getgenv = function() return fresh end, game = game, task = task, os = os,
        HttpService = HttpService, DateTime = DateTime, ExecutorRequest = ExecutorRequest,
        WebSocketConnect = WebSocketConnect, GetResponseStatus = GetResponseStatus, GetResponseBody = GetResponseBody,
        GenerateSessionGuid = GenerateSessionGuid, GetRegistrationInfo = GetRegistrationInfo,
        SerializeData = SerializeData, SanitizeForOutput = SanitizeForOutput, LuaEncode = LuaEncode, Notify = Notify, warn = warn, print = print,
        StartUploadQueue = function() end, ResetScriptMappingState = function() end,
        StartScriptMapping = function() end, PublishScriptMappingStatus = function() task.wait(100) end,
    }, { __index = getfenv() })
    bootEnv.loadstring = function(text)
        if text == "__compiler_error__" then error("compiler unavailable") end
        local fn, err = loadstring(text)
        if fn then setfenv(fn, bootEnv) end
        return fn, err
    end
    local old = assert(bootEnv.loadstring(LEGACY))
    local oldThread = task.spawn(old)
    task.wait(1)
    local token = fresh.MCP_Connector
    assert(downloads == 1 and token.Running and token.Bridge.Transport == "ws")
    ws.OnClose:Fire()
    task.wait(1)
    assert(token.Bridge.Transport == "http" and token.Bridge.Connected and downloads == 1)
    fresh.MCP_Loaded = false
    assert(bootEnv.loadstring(BOOT))()
    assert(fresh.MCP_Connector == token and fresh.MCP_Loaded == true)
    fresh.MCP_AutoReconnect = false
    task.wait(3)
    assert(fresh.MCP_Connector == nil and fresh.MCP_Loaded == false and coroutine.status(oldThread) == "dead")
    assert(token.Bridge.PollThread == nil)
    passed += 1
    bridge, ws = fixture()
    local retries = { DisableInitialScriptDecompMapping = true }
    local tries, downloads, failMode = 0, 0, "network"
    local game = {}
    function game:HttpGet()
        downloads += 1
        tries += 1
        if failMode == "network" and tries < 3 then error("server offline") end
        if failMode == "compile" and tries < 3 then return "this is invalid Luau" end
        if failMode == "compiler-error" and tries < 3 then return "__compiler_error__" end
        if failMode == "runtime" and tries < 3 then return "error('initialization failed')" end
        return BOOT
    end
    bootEnv.game = game
    bootEnv.getgenv = function() return retries end
    local function startLoader()
        tries = 0
        retries = { DisableInitialScriptDecompMapping = true }
        local fn = assert(bootEnv.loadstring(LOADER))
        local thread = task.spawn(fn)
        task.wait(0.5)
        local dup = assert(bootEnv.loadstring(LOADER))
        dup()
        assert(tries == 1 and retries.MCP_Loader == thread)
        task.wait(4)
        assert(tries == 3 and retries.MCP_Connector and retries.MCP_Connector.Bridge.Connected)
        retries.MCP_AutoReconnect = false
        task.wait(0.3)
        assert(retries.MCP_Loader == nil and retries.MCP_Connector == nil)
        return thread
    end
    startLoader()
    assert(downloads == 3)
    failMode = "compile"
    startLoader()
    assert(downloads == 6)
    failMode = "runtime"
    startLoader()
    assert(downloads == 9)
    failMode = "compiler-error"
    startLoader()
    assert(downloads == 12)
    passed += 1

    local function runStopped()
        retries = { DisableInitialScriptDecompMapping = true }
        failMode = "network"
        tries = 0
        local fn = assert(bootEnv.loadstring(LOADER))
        local thread = task.spawn(fn)
        task.wait(0.2)
        retries.MCP_AutoReconnect = false
        task.wait(1.2)
        assert(tries == 1 and retries.MCP_Loader == nil and coroutine.status(thread) == "dead")
    end
    runStopped()
    passed += 1
    finished = true
end)

local steps = 0
while not finished and #queue > 0 do
    table.sort(queue, function(a, b) return a.wake < b.wake end)
    local item = table.remove(queue, 1)
    time = item.wake
    resume(item.thread)
    steps += 1
    assert(steps < 10000, "scheduler stalled")
end
assert(finished and passed == 18, "transport checks did not finish")
getfenv().print("18 transport checks passed")
`;
  const dir = mkdtempSync(path.join(tmpdir(), "connector-transport-"));
  try {
    const file = path.join(dir, "harness.luau");
    writeFileSync(file, `local HEADER = ${JSON.stringify(header)}\nlocal BOOT = ${JSON.stringify(boot)}\nlocal LEGACY = ${JSON.stringify(legacy)}\nlocal LOADER = ${JSON.stringify(buildLoaderSnippet())}\n` + harness);
    assert.match(execFileSync(bin, [file], { encoding: "utf8", timeout: 15000 }), /18 transport checks passed/);
    assert.match(buildLoaderSnippet(), /while env\.MCP_AutoReconnect/);
    assert.match(buildLoaderSnippet(), /DisableWebSocket = false/);
    assert.doesNotMatch(buildLoaderSnippet(), /\b(?:print|warn|Notify)\s*\(/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("Windows and dashboard copy the same loader", () => {
  const dashboard = readFileSync(new URL("../src/http/assets/dashboard/dashboard.js", import.meta.url), "utf8");
  const start = dashboard.indexOf("function normalizeDashboardBridgeUrl(");
  const end = dashboard.indexOf("function buildDashboardMcpRelaySnippet(", start);
  const render = runInNewContext(dashboard.slice(start, end) + "; buildDashboardLoaderSnippet", { URL });
  assert.equal(render("localhost:16384"), buildLoaderSnippet("localhost:16384"));
  assert.equal(render("10.0.0.4:17777"), buildLoaderSnippet("10.0.0.4:17777"));
});
