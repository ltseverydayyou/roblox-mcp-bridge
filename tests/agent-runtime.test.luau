local build = require("../agent-runtime")
local checks = 0
local function check(value, message) checks += 1 assert(value, message) end
local function rejects(fn, expected)
    local ok, err = pcall(fn)
    check(not ok and tostring(err):find(expected, 1, true) ~= nil, "Expected " .. expected .. ": " .. tostring(err))
end

local function signal()
    local self = { connections = {} }
    function self:Connect(fn)
        local con = { active = true, fn = fn }
        function con:Disconnect() self.active = false end
        table.insert(self.connections, con)
        return con
    end
    function self:Fire(...)
        for _, con in self.connections do if con.active then con.fn(...) end end
    end
    return self
end

local function fixture()
    local queue, objects, created = {}, {}, {}
    local mainThread = coroutine.running()
    local clock, id = 1000, 0
    local scheduler = {}
    function scheduler.defer(fn)
        local thread = coroutine.create(fn)
        table.insert(queue, { thread = thread, at = clock })
        return thread
    end
    function scheduler.delay(seconds, fn)
        local thread = coroutine.create(fn)
        table.insert(queue, { thread = thread, at = clock + seconds * 1000 })
        return thread
    end
    function scheduler.wait(seconds)
        if coroutine.running() ~= mainThread then return coroutine.yield(seconds or 0) end
        clock += (seconds or 0) * 1000
    end
    function scheduler.cancel(thread) coroutine.close(thread) end
    local function flush()
        for _ = 1, 1000 do
            local index
            for i, entry in queue do if entry.at <= clock then index = i break end end
            if not index then return end
            local entry = table.remove(queue, index)
            if coroutine.status(entry.thread) ~= "dead" then
                local ok, delay = coroutine.resume(entry.thread)
                assert(ok, delay)
                if coroutine.status(entry.thread) ~= "dead" then table.insert(queue, { thread = entry.thread, at = clock + (delay or 0) * 1000 }) end
            end
        end
        error("Scheduler overflow")
    end
    local console = signal()
    local api = build({
        task = scheduler,
        now = function() return clock end,
        clock = function() return clock / 1000 end,
        id = function() id += 1 return tostring(id) end,
        clean = function(value) return value end,
        risk = function() end,
        decode = function(value) return value end,
        resolve = function(data) assert(objects[data.path], "INVALID_TARGET") return objects[data.path] end,
        new = function(class)
            local obj = { ClassName = class, Value = 1, Changed = signal() }
            function obj:Destroy() self.destroyed = true end
            table.insert(created, obj)
            return obj
        end,
        logs = { MessageOut = console },
        players = { LocalPlayer = { CharacterAdded = signal(), Character = { Name = "Character" } } },
    })
    return api, flush, objects, created, console, function(ms) clock += ms flush() end
end

do
    local api, flush = fixture()
    local request = { id = "one", agentId = "alice", source = 'print("captured"); return 42, "done"', idempotencyKey = "retry" }
    local job = api.start(request, false)
    check(job.state == "running", "Execution must acknowledge a running job")
    flush()
    job = api.job({ jobId = job.jobId, agentId = "alice" })
    check(job.state == "completed" and job.result[1] == 42 and job.result[2] == "done", "Return values lost")
    check(job.logs[1].text == "captured", "Logs lost")
    request.id = "retry-request"
    check(api.start(request, false).jobId == job.jobId, "Retry executed twice")
    rejects(function() api.start({ id = "conflict", agentId = "alice", source = "return 43", idempotencyKey = "retry" }, false) end, "IDEMPOTENCY_CONFLICT")
    rejects(function() api.job({ jobId = job.jobId, agentId = "bob" }) end, "OWNER_MISMATCH")
    local bad = api.start({ id = "syntax", source = "local = invalid" }, false)
    check(bad.state == "failed" and bad.error ~= nil, "Compile errors must be returned")
    local runtime = api.start({ id = "runtime", source = 'error("runtime failure")' }, false)
    flush()
    check(api.job({ jobId = runtime.jobId }).state == "failed", "Runtime errors must be recorded")
end

do
    local api, flush, _, created = fixture()
    local source = 'local obj=scope:new("Part"); scope:set(obj,"Value",7); scope:connect(obj.Changed,function() end); scope:spawn(function() while true do scope:wait(1) end end); return obj'
    local first = api.start({ id = "scope1", agentId = "alice", name = "overlay", source = source }, true)
    flush()
    check(#api.listScripts({ agentId = "alice" }).scripts == 1, "Scope must survive initial chunk completion")
    check(created[1].Value == 7, "Tracked property was not applied")
    api.start({ id = "scope2", agentId = "alice", name = "overlay", source = source }, true)
    check(created[1].destroyed and created[1].Value == 1, "Replacement failed to clean the previous scope")
    check(not created[1].Changed.connections[1].active, "Connection leaked")
    flush()
    created[2].Value = 9
    api.stop({ name = "overlay", agentId = "alice" })
    check(created[2].Value == 9, "Cleanup overwrote an external property change")
    check(created[2].destroyed and #api.listScripts({ agentId = "alice" }).scripts == 0, "Stop did not release resources")
    api.job({ jobId = first.jobId, agentId = "alice", operation = "delete" })
    rejects(function() api.job({ jobId = first.jobId, agentId = "alice" }) end, "STALE_HANDLE")
    for n = 1, 40 do
        local job = api.start({ id = tostring(n), name = tostring(n), source = "return true" }, true)
        flush()
        api.job({ jobId = job.jobId, operation = "cancel" })
    end
    check(#api.listScripts({}).scripts == 0, "Cancelled scopes still occupy script slots")
end

do
    local api = fixture()
    local first
    for n = 1, 32 do
        local request = { id = tostring(n), source = "return true", idempotencyKey = tostring(n) }
        local job = api.start(request, false)
        if n == 1 then first = { request = request, job = job } end
    end
    check(api.start(first.request, false).jobId == first.job.jobId, "Idempotent retry incorrectly rejected at the job limit")
    rejects(function() api.start({ id = "overflow", source = "return true" }, false) end, "JOB_LIMIT")
end

do
    local api = fixture()
    local entries = {}
    for n = 1, 55 do table.insert(entries, { value = n }) end
    local first = api.page({ agentId = "alice", limit = 20 }, entries)
    check(#first.entries == 20 and first.hasMore and first.nextCursor ~= nil, "Pagination did not provide a cursor")
    rejects(function() api.page({ agentId = "bob", cursor = first.nextCursor }) end, "OWNER_MISMATCH")
    local second = api.page({ agentId = "alice", cursor = first.nextCursor, limit = 50 })
    check(#second.entries == 35 and second.entries[1].value == 21 and not second.hasMore, "Continuation skipped or repeated rows")
    rejects(function() api.page({ agentId = "alice", cursor = first.nextCursor }) end, "STALE_HANDLE")
    for n = 1, 25 do api.start({ id = tostring(n), source = "return true" }, false) end
    local page = api.list({ limit = 10 })
    check(#page.jobs == 10 and page.hasMore, "Job listing must paginate")
    check(#api.list({ cursor = page.nextCursor, limit = 50 }).jobs == 15, "Job listing continuation failed")
end

do
    local api, _, objects, _, console, advance = fixture()
    local change = signal()
    objects.target = { Value = 2, ChildAdded = signal(), ChildRemoved = signal(), GetPropertyChangedSignal = function(_, prop) assert(prop == "Value", "BAD_PROPERTY") return change end }
    local watch = api.watch({ agentId = "alice", targets = { { path = "target", properties = { "Value" } } }, ttlSeconds = 1 })
    objects.target.Value = 3
    change:Fire()
    local events = api.events({ agentId = "alice", cursor = watch.cursor })
    check(#events.events == 1 and events.events[1].data.value == 3, "Watch did not capture the property")
    check(#api.events({ agentId = "bob" }).events == 0, "Events leaked to another agent")
    rejects(function() api.unwatch({ agentId = "bob", watchId = watch.watchId }) end, "OWNER_MISMATCH")
    advance(1001)
    check(not change.connections[1].active, "Expired watch connection leaked")
    rejects(function() api.watch({ targets = { { path = "target", properties = { "Value", "Invalid" } } } }) end, "BAD_PROPERTY")
    check(not change.connections[2].active, "Partially registered watch leaked after setup failed")
    local log = api.watch({ includeConsole = true, throttleMs = 20 })
    for n = 1, 520 do console:Fire("line " .. tostring(n), "info") advance(25) end
    local page = api.events({ cursor = log.cursor, limit = 50 })
    check(page.dropped and #page.events == 50 and page.hasMore, "Event buffer overflow must be bounded and reported")
    api.unwatch({ watchId = log.watchId })
    check(api.wait({ path = "target", property = "Value", value = 3, timeoutMs = 1 }, "property").matched, "Property wait did not match")
    check(not api.wait({ path = "missing", deadlineAt = 1, timeoutMs = 10 }, "instance").matched, "Expired wait did not stop")
    check(api.wait({ timeoutMs = 1 }, "character").matched, "Character readiness was not recognized")
    api.close()
end

print("Agent runtime checks passed: " .. tostring(checks))
