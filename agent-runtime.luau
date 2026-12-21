return function(ctx)
    local task = ctx.task or task
    local clock = ctx.clock or os.clock
    local function now() return ctx.now and ctx.now() or DateTime.now().UnixTimestampMillis end
    local jobs = {}
    local scripts = {}
    local watches = {}
    local events = {}
    local seq = 0
    local readers = {}
    local api = {}

    local function owner(data)
        return tostring(data.agentId or "default")
    end

    local function bounded(n, fallback, lo, hi)
        return math.clamp(tonumber(n) or fallback, lo, hi)
    end

    local function emit(kind, data, agent)
        seq += 1
        table.insert(events, { seq = seq, type = kind, time = now(), data = ctx.clean(data), agentId = agent })
        if #events > 500 then table.remove(events, 1) end
    end

    local function access(tbl, id, data)
        local item = tbl[id]
        assert(item, "STALE_HANDLE: unknown or expired handle " .. tostring(id))
        assert(item.owner == owner(data), "OWNER_MISMATCH: use the agentId that created this handle")
        return item
    end

    local function prune()
        local now = clock()
        for key, job in scripts do if job.scope.closed then scripts[key] = nil end end
        for id, job in jobs do
            if job.done and (not job.scope or job.scope.closed) and now - job.done > 900 then jobs[id] = nil end
        end
        for id, page in readers do
            if now - page.time > 120 then readers[id] = nil end
        end
        for id, watch in watches do
            if now >= watch.expires then
                for _, con in watch.cons do con:Disconnect() end
                watches[id] = nil
                emit("watch-expired", { watchId = id }, watch.owner)
            end
        end
    end

    local function scopeNew()
        local scope = { closed = false, cons = {}, tasks = {}, objs = {}, props = {}, cleanups = {} }
        function scope:connect(signal, fn)
            assert(not self.closed, "SCRIPT_STOPPED")
            local con = signal:Connect(function(...)
                if self.closed then return end
                local thread = coroutine.running()
                self.tasks[thread] = true
                local ok, err = pcall(fn, ...)
                self.tasks[thread] = nil
                if not ok and not self.closed then error(err) end
            end)
            self.cons[con] = true
            return con
        end
        function scope:disconnect(con)
            if self.cons[con] then con:Disconnect() self.cons[con] = nil end
        end
        function scope:spawn(fn, ...)
            assert(not self.closed, "SCRIPT_STOPPED")
            local args = table.pack(...)
            local thread
            thread = task.defer(function()
                if self.closed then return end
                local ok, err = pcall(fn, table.unpack(args, 1, args.n))
                self.tasks[thread] = nil
                if not ok and not self.closed then error(err) end
            end)
            self.tasks[thread] = true
            return thread
        end
        function scope:new(class, parent)
            assert(not self.closed, "SCRIPT_STOPPED")
            local obj = ctx.new and ctx.new(class) or Instance.new(class)
            table.insert(self.objs, obj)
            obj.Parent = parent
            return obj
        end
        function scope:set(obj, key, value)
            assert(not self.closed, "SCRIPT_STOPPED")
            local props = self.props[obj]
            if not props then props = {} self.props[obj] = props end
            local entry = props[key]
            if not entry then entry = { old = obj[key] } props[key] = entry end
            entry.value = value
            if obj[key] ~= value then obj[key] = value end
        end
        function scope:cleanup(fn)
            assert(not self.closed, "SCRIPT_STOPPED")
            table.insert(self.cleanups, fn)
        end
        function scope:wait(seconds)
            assert(not self.closed, "SCRIPT_STOPPED")
            task.wait(seconds)
            assert(not self.closed, "SCRIPT_STOPPED")
        end
        function scope:close()
            if self.closed then return end
            self.closed = true
            for con in self.cons do pcall(function() con:Disconnect() end) end
            for thread in self.tasks do if thread ~= coroutine.running() then pcall(task.cancel, thread) end end
            for obj, props in self.props do
                for key, entry in props do
                    pcall(function() if obj[key] == entry.value and obj[key] ~= entry.old then obj[key] = entry.old end end)
                end
            end
            for _, obj in self.objs do pcall(function() obj:Destroy() end) end
            for i = #self.cleanups, 1, -1 do pcall(self.cleanups[i]) end
            table.clear(self.cons) table.clear(self.tasks) table.clear(self.objs) table.clear(self.props) table.clear(self.cleanups)
        end
        return scope
    end

    local function jobInfo(job)
        return { jobId = job.id, state = job.state, name = job.name, error = job.error, result = job.result, logs = job.logs, startedAt = job.startedAt, endedAt = job.endedAt, managed = job.managed, stopped = job.scope and job.scope.closed or false }
    end

    function api.start(data, managed)
        prune()
        ctx.risk(data, data.source)
        local id = "job:" .. owner(data) .. ":" .. tostring(data.idempotencyKey or data.id)
        if jobs[id] then
            local old = access(jobs, id, data)
            assert(old.source == data.source and old.managed == (managed == true), "IDEMPOTENCY_CONFLICT: this key belongs to a different execution")
            return jobInfo(old)
        end
        local count = 0
        local total = 0
        for _, job in jobs do total += 1 if job.state == "running" then count += 1 end end
        assert(count < 32, "JOB_LIMIT: wait for or cancel a running job")
        assert(total < 200, "JOB_LIMIT: delete completed jobs before starting more")
        local name = tostring(data.name or id)
        local key = owner(data) .. "\0" .. name
        if managed then
            local size = 0
            for _ in scripts do size += 1 end
            if not scripts[key] then assert(size < 32, "SCRIPT_LIMIT: stop an existing managed script") end
        end
        local fn, err = loadstring(data.source, "=MCP/" .. name)
        local job = { source = data.source, id = id, owner = owner(data), name = name, managed = managed == true, state = "running", logs = {}, startedAt = now() }
        jobs[id] = job
        if not fn then
            job.state = "failed" job.error = tostring(err) job.done = clock() job.endedAt = now()
            emit("job-failed", jobInfo(job), job.owner)
            return jobInfo(job)
        end
        if managed then
            local old = scripts[key]
            if old then old.scope:close() if old.thread then pcall(task.cancel, old.thread) end if old.state == "running" then old.state = "cancelled" end old.done = clock() old.endedAt = now() end
            job.scope = scopeNew()
            scripts[key] = job
        end
        local env = setmetatable({ scope = job.scope }, { __index = getfenv(fn) })
        local function log(level, ...)
            local args = table.pack(...)
            local parts = {}
            for i = 1, args.n do parts[i] = tostring(args[i]) end
            local msg = table.concat(parts, "\t"):sub(1, 1000)
            table.insert(job.logs, { level = level, text = msg })
            if #job.logs > 50 then table.remove(job.logs, 1) end
            emit("job-log", { jobId = id, level = level, text = msg }, job.owner)
        end
        env.print = function(...) log("info", ...) print(...) end
        env.warn = function(...) log("warn", ...) warn(...) end
        local envOk, envError = pcall(setfenv, fn, env)
        if not envOk then
            job.state = "failed" job.error = tostring(envError) job.done = clock() job.endedAt = now()
            if job.scope then job.scope:close() scripts[key] = nil end
            return jobInfo(job)
        end
        job.thread = task.defer(function()
            local ok, result = xpcall(function()
                local identity = ctx.callable and ctx.callable("setthreadidentity") or setthreadidentity
                if type(identity) == "function" then identity(tonumber(data.threadContext) or 8) end
                return table.pack(fn(job.scope))
            end, function(e) return debug.traceback(tostring(e), 2) end)
            if job.state == "cancelled" then return end
            job.state = ok and "completed" or "failed"
            if ok then job.result = ctx.clean(result) else job.error = tostring(result) if job.scope then job.scope:close() end end
            job.done = clock() job.endedAt = now()
            emit(ok and "job-completed" or "job-failed", jobInfo(job), job.owner)
        end)
        emit("job-started", jobInfo(job), job.owner)
        return jobInfo(job)
    end

    function api.job(data)
        prune()
        local job = access(jobs, data.jobId, data)
        if data.operation == "cancel" then
            if job.scope then job.scope:close() end
            if job.state == "running" then
                job.state = "cancelled" job.done = clock() job.endedAt = now()
                if job.thread then pcall(task.cancel, job.thread) end
                emit("job-cancelled", jobInfo(job), job.owner)
            end
        elseif data.operation == "delete" then
            assert(job.state ~= "running" and (not job.scope or job.scope.closed), "JOB_RUNNING: cancel or stop the script before deleting its job")
            jobs[data.jobId] = nil
        end
        return jobInfo(job)
    end

    function api.list(data)
        prune()
        if data.cursor then local page = api.page(data) page.jobs = page.entries page.entries = nil return page end
        local out = {}
        for _, job in jobs do if job.owner == owner(data) then table.insert(out, jobInfo(job)) end end
        table.sort(out, function(a, b) return a.startedAt > b.startedAt end)
        local page = api.page(data, out)
        page.jobs = page.entries page.entries = nil
        return page
    end

    function api.listScripts(data)
        prune()
        local out = {}
        for _, job in scripts do if job.owner == owner(data) and not job.scope.closed then table.insert(out, jobInfo(job)) end end
        return { scripts = out, count = #out }
    end

    function api.stop(data)
        local key = owner(data) .. "\0" .. tostring(data.name)
        local job = access(scripts, key, data)
        job.scope:close()
        if job.thread then pcall(task.cancel, job.thread) end
        if job.state == "running" then job.state = "cancelled" end
        job.done = clock() job.endedAt = now()
        scripts[key] = nil
        emit("script-stopped", jobInfo(job), job.owner)
        return jobInfo(job)
    end

    function api.page(data, entries)
        prune()
        local limit = bounded(data.limit, 20, 1, 50)
        local page = data.cursor and access(readers, data.cursor, data) or nil
        if not page then
            local count = 0
            for _ in readers do count += 1 end
            assert(count < 100, "CURSOR_LIMIT: finish or wait for existing result cursors to expire")
            local id = "page:" .. ctx.id()
            page = { id = id, owner = owner(data), entries = entries, index = 1, time = clock() }
            readers[id] = page
        end
        local out = {}
        local stop = math.min(#page.entries, page.index + limit - 1)
        for i = page.index, stop do table.insert(out, page.entries[i]) end
        page.index = stop + 1 page.time = clock()
        local more = page.index <= #page.entries
        if not more then readers[page.id] = nil end
        return { entries = out, count = #out, total = #page.entries, hasMore = more, nextCursor = more and page.id or nil }
    end

    function api.wait(data, kind)
        local deadline = clock() + bounded(data.timeoutMs, 10000, 1, 120000) / 1000
        repeat
            local ok, obj = pcall(ctx.resolve, data)
            if kind == "character" then obj = ctx.players.LocalPlayer and ctx.players.LocalPlayer.Character ok = obj ~= nil end
            local pass = ok and obj ~= nil
            if pass and kind == "property" then
                local read, val = pcall(function() return obj[data.property] end)
                pass = read and val == ctx.decode(data.value)
            elseif pass and kind == "gui" then
                pass = obj:IsA("GuiObject") and obj.Visible and obj.AbsoluteSize.X > 0 and obj.AbsoluteSize.Y > 0
                local node = obj.Parent
                while pass and node and node ~= game do
                    if node:IsA("GuiObject") then pass = node.Visible elseif node:IsA("LayerCollector") then pass = node.Enabled end
                    node = node.Parent
                end
            end
            if pass then return { matched = true, target = ctx.clean(obj) } end
            task.wait(0.05)
        until clock() >= deadline or data.deadlineAt and now() >= data.deadlineAt
        return { matched = false, code = "WAIT_TIMEOUT", kind = kind }
    end

    function api.watch(data)
        prune()
        local count = 0
        for _ in watches do count += 1 end
        assert(count < 32, "WATCH_LIMIT: stop an existing watch")
        local id = "watch:" .. ctx.id()
        local watch = { owner = owner(data), cons = {}, expires = clock() + bounded(data.ttlSeconds, 300, 1, 1800), last = {} }
        watches[id] = watch
        local interval = bounded(data.throttleMs, 100, 20, 5000) / 1000
        local function add(signal, kind, key, read)
            table.insert(watch.cons, signal:Connect(function(...)
                local now = clock()
                if now >= watch.expires then
                    for _, con in watch.cons do con:Disconnect() end
                    watches[id] = nil
                    return
                end
                if watch.last[key] and now - watch.last[key] < interval then return end
                watch.last[key] = now
                local ok, value = pcall(read, ...)
                if ok then emit(kind, { watchId = id, key = key, value = value }, watch.owner) end
            end))
        end
        local ok, err = pcall(function()
        for i, target in data.targets or {} do
            local obj = ctx.resolve(target)
            for _, prop in target.properties or {} do
                add(obj:GetPropertyChangedSignal(prop), "property-changed", tostring(i) .. ":" .. prop, function() return obj[prop] end)
            end
            if data.includeChildren then
                add(obj.ChildAdded, "child-added", tostring(i) .. ":added", function(child) return child end)
                add(obj.ChildRemoved, "child-removed", tostring(i) .. ":removed", function(child) return child end)
            end
        end
        if data.includeConsole then add(ctx.logs.MessageOut, "console", "console", function(msg, level) return { text = msg, level = tostring(level) } end) end
        if data.includeCharacter then
            assert(ctx.players.LocalPlayer, "CHARACTER_NOT_READY")
            add(ctx.players.LocalPlayer.CharacterAdded, "character-added", "character", function(char) return char end)
        end
        end)
        if not ok then
            for _, con in watch.cons do pcall(function() con:Disconnect() end) end
            watches[id] = nil
            error(err)
        end
        watch.timer = task.delay(watch.expires - clock(), function()
            if watches[id] == watch then for _, con in watch.cons do con:Disconnect() end watches[id] = nil end
        end)
        return { watchId = id, cursor = seq, ttlSeconds = data.ttlSeconds or 300 }
    end

    function api.unwatch(data)
        local watch = access(watches, data.watchId, data)
        for _, con in watch.cons do con:Disconnect() end
        if watch.timer then pcall(task.cancel, watch.timer) end
        watches[data.watchId] = nil
        return { stopped = true, watchId = data.watchId }
    end

    function api.events(data)
        prune()
        local cursor = tonumber(data.cursor) or 0
        local limit = bounded(data.limit, 30, 1, 50)
        local out = {}
        local next = cursor
        local more = false
        for _, event in events do
            if event.seq <= cursor then continue end
            if event.agentId ~= owner(data) then next = event.seq continue end
            if #out >= limit then more = true break end
            table.insert(out, event) next = event.seq
        end
        return { events = out, nextCursor = next, hasMore = more, dropped = #events > 0 and cursor > 0 and cursor < events[1].seq - 1 or false, latestCursor = seq }
    end

    function api.interact(data)
        local action = data.action
        if action == "key" then
            local key = Enum.KeyCode[data.key]
            assert(key, "INVALID_KEY")
            local down = data.state ~= "up"
            local map = { Space = 0x20, Return = 0x0D, Tab = 0x09, Escape = 0x1B, Backspace = 0x08, LeftShift = 0xA0, RightShift = 0xA1, LeftControl = 0xA2, RightControl = 0xA3, LeftAlt = 0xA4, RightAlt = 0xA5, Up = 0x26, Down = 0x28, Left = 0x25, Right = 0x27 }
            local vk = #key.Name == 1 and string.byte(key.Name:upper()) or map[key.Name]
            local native = pcall(function() ctx.input:SendKeyEvent(down, key, false, game) end)
            if not native then
                assert(vk, "UNSUPPORTED_KEY: no executor VK mapping for this key")
                assert(type(keypress) == "function" and type(keyrelease) == "function", "UNSUPPORTED_API: keyboard input")
                if down then keypress(vk) else keyrelease(vk) end
            end
            if data.state == nil or data.state == "tap" then
                task.wait(bounded(data.holdMs, 50, 0, 2000) / 1000)
                if native then ctx.input:SendKeyEvent(false, key, false, game) else keyrelease(vk) end
            end
        elseif action == "pointer" or action == "touch" then
            local x, y = tonumber(data.x), tonumber(data.y)
            assert(x and y, "INVALID_COORDINATES")
            if action == "touch" then
                assert(type(ctx.input.SendTouchEvent) == "function", "UNSUPPORTED_API: touch input")
                ctx.input:SendTouchEvent(1, Enum.UserInputState.Begin.Value, x, y)
                task.wait(0.05)
                ctx.input:SendTouchEvent(1, Enum.UserInputState.End.Value, x, y)
            else
                ctx.input:SendMouseMoveEvent(x, y, game)
                if data.state ~= "move" then
                    local button = data.button == "right" and 1 or 0
                    ctx.input:SendMouseButtonEvent(x, y, button, true, game, 0)
                    task.wait(0.05)
                    ctx.input:SendMouseButtonEvent(x, y, button, false, game, 0)
                end
            end
        elseif action == "prompt" then
            local obj = ctx.resolve(data)
            assert(obj:IsA("ProximityPrompt"), "INVALID_TARGET: expected ProximityPrompt")
            local fire = ctx.callable("fireproximityprompt")
            assert(fire, "UNSUPPORTED_API: fireproximityprompt")
            fire(obj)
        else error("INVALID_ACTION") end
        return { action = action, performed = true }
    end

    function api.close()
        for _, job in jobs do
            if job.scope then job.scope:close() end
            if job.state == "running" then job.state = "cancelled" if job.thread then pcall(task.cancel, job.thread) end end
        end
        for _, watch in watches do for _, con in watch.cons do con:Disconnect() end if watch.timer then pcall(task.cancel, watch.timer) end end
        table.clear(watches) table.clear(scripts)
    end

    return api
end
