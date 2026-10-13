import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { buildLoaderSnippet } from "../src/shared/connector-snippet.mjs";

const source = readFileSync(new URL("../connector.luau", import.meta.url), "utf8");
const bin = process.env.LUAU_BIN || "luau";
const available = !spawnSync(bin, ["--help"], { stdio: "ignore" }).error;

test("connector status uses UI notifications and the copied loader stays silent", () => {
  assert.doesNotMatch(source, /\b(?:print|warn)\s*\(/);
  assert.doesNotMatch(buildLoaderSnippet(), /\b(?:print|warn|Notify|error)\s*\(/);
});

test("notification downloads and UI failures cannot block or leak reconnect workers", { skip: !available }, () => {
  const helper = source.slice(source.indexOf("local function TimedCall("), source.indexOf("local function BridgeRequest("));
  const start = source.lastIndexOf("Owner.Running = false");
  const cleanup = source.slice(start, source.indexOf("if Owner.Bridge", start));
  const harness = String.raw`
local time = 0
local queue, cancelled = {}, {}
local task = {}
local function resume(thread, ...)
    if cancelled[thread] then return end
    local ok, delay = coroutine.resume(thread, ...)
    assert(ok, tostring(delay))
    if coroutine.status(thread) ~= "dead" then
        table.insert(queue, { thread = thread, wake = time + (delay or 0.01) })
    end
end
function task.spawn(fn, ...)
    local thread = coroutine.create(fn)
    resume(thread, ...)
    return thread
end
function task.defer(fn)
    local thread = coroutine.create(fn)
    table.insert(queue, { thread = thread, wake = time })
    return thread
end
function task.wait(delay) return coroutine.yield(delay or 0.01) end
function task.cancel(thread) cancelled[thread] = true end
local os = { clock = function() return time end }
local function advance(seconds)
    local deadline, steps = time + seconds, 0
    while #queue > 0 do
        table.sort(queue, function(a, b) return a.wake < b.wake end)
        local item = queue[1]
        if item.wake > deadline then break end
        table.remove(queue, 1)
        time = item.wake
        resume(item.thread)
        steps += 1
        assert(steps < 10000, "notification worker stalled")
    end
    time = deadline
end
local console = 0
local function print() console += 1 end
local function warn() console += 1 end
local function fixture(mode)
    local Env, Owner = { MCP_AutoReconnect = true }, { Running = true }
    local stats = { mode = mode or "ok", downloads = 0, calls = 0, shown = {} }
    local game = {}
    function game:HttpGet(url)
        assert(url == "https://raw.githubusercontent.com/ltseverydayyou/Nameless-Admin/main/NamelessAdminNotifications.lua")
        stats.downloads += 1
        stats.fetch = coroutine.running()
        if stats.mode == "network" then error("offline") end
        if stats.mode == "hang" then task.wait(100) end
        if stats.mode == "slow" then task.wait(2) end
        return "notification source"
    end
    local function loadstring(src)
        assert(src == "notification source")
        if stats.mode == "compile" then return nil, "invalid code" end
        if stats.mode == "compiler-error" then error("compiler unavailable") end
        return function()
            if stats.mode == "init" then error("UI service unavailable") end
            if stats.mode == "bad-api" then return {} end
            return { Notify = function(info)
                stats.calls += 1
                stats.render = coroutine.running()
                if stats.mode == "ui-error" then error("UI destroyed") end
                if stats.mode == "ui-hang" then task.wait(100) end
                table.insert(stats.shown, info)
            end }
        end
    end
` + helper + `
    local function stop()
` + cleanup + String.raw`
    end
    return Notify, stats, Owner, stop, Env
end

local passed = 0
local notify, stats, owner, stop = fixture()
notify("Connected using WebSocket")
notify("WebSocket fallback to HTTP")
assert(stats.downloads == 0 and #stats.shown == 0, "notifications blocked caller")
advance(2)
assert(stats.downloads == 1 and #stats.shown == 2 and owner.NoticeTask == nil)
assert(stats.shown[1].Title == "Roblox MCP" and stats.shown[1].Duration == 5)
assert(stats.shown[1].Description == "Connected using WebSocket")
notify("Connected using HTTP")
advance(1)
assert(stats.downloads == 1 and #stats.shown == 3)
stop()
passed += 1

for _, mode in { "network", "compile", "compiler-error", "init", "bad-api" } do
    notify, stats, owner, stop = fixture(mode)
    notify("Reconnecting")
    advance(1)
    assert(stats.downloads == 1 and #stats.shown == 0 and owner.NoticeTask == nil)
    stats.mode = "ok"
    notify("Connected using HTTP")
    advance(1)
    assert(stats.downloads == 1, "notification fetch retry was not throttled")
    advance(31)
    notify("Connected using WebSocket")
    advance(1)
    assert(stats.downloads == 2 and #stats.shown == 1)
    stop()
    passed += 1
end

notify, stats, owner, stop = fixture("hang")
for n = 1, 20 do notify("Reconnecting " .. tostring(n)) end
advance(11)
assert(stats.downloads == 1 and #stats.shown == 0)
assert(cancelled[stats.fetch] and owner.NoticeCall == nil and owner.NoticeTask == nil)
advance(101)
assert(#stats.shown == 0, "timed out fetch resumed")
stop()
passed += 1

notify, stats, owner, stop = fixture("slow")
for n = 1, 20 do notify("Status " .. tostring(n)) end
notify("Status 20")
advance(8)
assert(stats.downloads == 1 and #stats.shown == 8, "notification backlog grew without a limit")
assert(stats.shown[1].Description == "Status 13" and stats.shown[8].Description == "Status 20")
stop()
passed += 1

notify, stats, owner, stop = fixture("ui-error")
notify("Connected")
notify("Reconnecting")
advance(2)
assert(stats.calls == 2 and #stats.shown == 0 and owner.NoticeTask == nil)
stats.mode = "ok"
notify("Connected again")
advance(1)
assert(stats.downloads == 1 and #stats.shown == 1)
stop()
passed += 1

notify, stats, owner, stop = fixture("ui-hang")
notify("Connected")
advance(4)
assert(cancelled[stats.render] and owner.NoticeCall == nil and owner.NoticeTask == nil)
assert(#stats.shown == 0)
stop()
passed += 1

notify, stats, owner, stop = fixture("hang")
notify("Connecting")
advance(0.1)
assert(owner.NoticeTask and owner.NoticeCall)
local worker, call = owner.NoticeTask, owner.NoticeCall
stop()
assert(cancelled[worker] and cancelled[call] and owner.NoticeTask == nil and owner.NoticeCall == nil)
advance(101)
notify("Stopped")
assert(stats.downloads == 1 and #stats.shown == 0)
passed += 1

assert(console == 0 and passed == 11, "notification checks did not finish silently")
getfenv().print("11 notification checks passed")
`;
  const dir = mkdtempSync(path.join(tmpdir(), "connector-notifications-"));
  try {
    const file = path.join(dir, "harness.luau");
    writeFileSync(file, harness);
    assert.match(execFileSync(bin, [file], { encoding: "utf8", timeout: 15000 }), /11 notification checks passed/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
