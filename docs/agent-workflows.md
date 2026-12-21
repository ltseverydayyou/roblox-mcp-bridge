# Agent workflows

Version 2.6 adds explicit request routing, execution jobs, managed scripts, bounded waits, event watches and paginated results. Reload the current executor loader after rebuilding the bridge. Client-side additions require a current connector.

Call `get-tool-guide` with `topic` set to `connection`, `files`, `documentation`, or `screenshots` for a short list of the relevant MCP calls. Pass `{}` to list topics.

## Check the bridge

`get-bridge-status` reports the version, MCP transport, bridge role, uptime, and local connection count. It takes no arguments and works before a Roblox client connects. A secondary bridge returns `null` for the count because the primary tracks those connections.

## Select a client

Call `list-clients`, then reuse the full `clientId` and a unique stable `agentId` on executor tools. `set-active-client` with an `agentId` changes only that agent's selection. An explicit `clientId` always wins. Another agent or a dashboard selection cannot move an in-flight request to another game.

Call `wait-for-ready` after connecting. `get-connector-state` reports the connector version, protocol version, supported tools, session and character readiness. Legacy connectors have no readiness handshake and are reported as legacy rather than assumed to support the new tools. After a disconnect, list and select the intended client again.

Tool results include `structuredContent` with `data`, `requestId`, `isError`, and available client/session/place/job metadata. Prefer `data` over parsing the displayed Luau. Roblox values use descriptors such as `{ "type": "Vector3", "x": 1, "y": 2, "z": 3 }` and `{ "type": "Instance", "path": "Workspace.Part", "debugId": "...", "className": "Part" }`. Deep, cyclic or oversized values include truncation markers. Text output remains available for existing agents.

## Review imported files

Use `import-chatgpt-files` with the ChatGPT attachment object to stage a file. Pass its `structuredContent.data.files` entry’s `localPath` and `sha256` to `read-imported-file` with the desired `startLine` and `lineCount`. `nextLine` tells you where to continue. The reader supports staged `.lua`, `.luau`, and `.txt` files up to 2 MiB.

## Find executor documentation

`get-exploit-api` retrieves the public [executor documentation index](https://raw.githubusercontent.com/ltseverydayyou/ltseverydayyou.github.io/main/scripts/executor-api-docs.json). Pass `executor` with a name or ID, or `{}` to list all sources. Each entry gives a documentation URL and identifies whether it describes an executor or a compatibility standard. The website JSON holds the provider list.

## Execute and inspect jobs

`execute`, `execute-file` and `execute-chatgpt-luau` acknowledge an execution with `data.jobId`. Poll `get-job` with that ID until its state is `completed`, `failed` or `cancelled`. Jobs retain bounded logs, return values, compile errors and runtime errors. Acceptance does not mean execution succeeded.

Pass the same `idempotencyKey` when retrying the same source. The connector returns the original job instead of running it again. Reusing a key for different source or execution mode reports `IDEMPOTENCY_CONFLICT`. The key is scoped to an agent and the connector runtime; it does not persist after reinjection or teleport. Inspect the existing job before retrying after a timeout.

Use `cancel-job` to cancel a yielding job and close its registered scope. A non-yielding Luau thread cannot be guaranteed to stop. `list-jobs` supports `limit` and `nextCursor`. Completed jobs expire after 15 minutes; `get-job` with `operation="delete"` releases a completed, stopped job immediately. Live managed scopes keep their job available.

## Manage scripts and cleanup

`run-script` starts a named agent-owned script. Starting a new execution under the same name cleans the previous scope before running the replacement. `list-running-scripts` includes live scopes even after the initial chunk returns. `stop-script` closes the scope.

Pass this source in `run-script.code`:

```lua
local part = scope:new("Part", workspace)
scope:set(part, "Anchored", true)
scope:connect(game:GetService("RunService").Heartbeat, function()
    if part.Parent then
        part.CFrame = CFrame.new(0, 10, 0)
    end
end)
return part
```

| Scope method | Cleanup behavior |
|---|---|
| `scope:connect(signal, callback)` | Disconnects the connection and cancels tracked callback threads. |
| `scope:disconnect(connection)` | Disconnects and removes a tracked connection immediately. |
| `scope:spawn(callback, ...)` | Tracks a deferred thread and cancels it on stop. |
| `scope:new(className, parent)` | Destroys the created instance on stop. |
| `scope:set(instance, property, value)` | Restores the original value if the current value still matches the scope's last write. |
| `scope:cleanup(callback)` | Runs callbacks in reverse registration order. |
| `scope:wait(seconds)` | Stops yielding loops when the scope closes. |

Only resources registered through the scope can be cleaned. Ordinary `Instance.new`, `signal:Connect` and untracked `task.spawn` calls remain the script's responsibility. An external property change is preserved during cleanup.

## Wait and observe

Use `wait-for-instance`, `wait-for-property`, `wait-for-gui` and `wait-for-character` with a bounded `timeoutMs`. Property waits accept primitives or typed Vector3, Vector2, Color3, CFrame, UDim, UDim2 and EnumItem descriptors. GUI waits check visibility, nonzero size and visible/enabled ancestors. A wait that does not match returns `matched=false` with `WAIT_TIMEOUT`.

`watch-events` watches selected properties, child changes, console or character changes. It returns a watch ID and sequence cursor. Read `get-events` using the cursor, then advance to `nextCursor`. `hasMore` indicates another page. `dropped=true` means older buffered events are no longer available. Watches are owned by an agent, throttled and automatically expire. Call `stop-watching` when finished.

## Search and interact

`search-instances`, `script-grep` and `list-jobs` return `hasMore` and `nextCursor`. Continue with the same client and agent. Instance searches snapshot at most 5,000 results. Script searches cap matched blocks through `maxResults`; each block and page has an output budget. Script grep's `limit` now counts matching blocks per page. Cursors expire after two minutes. Keep the original filters when continuing a snapshot.

Call `get-executor-capabilities` before executor-specific operations. It reports resolved API paths, input availability, protocol version and resource limits without invoking discovered functions. `search-executor-functions` remains available for narrow discovery. `interact` supports key tap/down/up, pointer click/move, touch tap and ProximityPrompt activation. Actual availability depends on the executor and Roblox client. `click-button` defaults to one `Activated` signal to avoid firing multiple handlers for one requested action.

## Request limits and transports

Mutating requests are serialized per client, including requests coming through secondary relays. Read-only requests can run in parallel. Serialization covers each tool request; an acknowledged execution job may continue running afterwards. Queues reject overload with `QUEUE_FULL` rather than silently discarding commands. Expired queued commands are removed before delivery. Cancellation removes waiting requests; cancelling a tool call does not undo execution already started. Use its job ID for cancellation.

Stdio remains the default. Desktop users can opt into localhost Streamable HTTP:

```powershell
node dist/index.js --transport http
```

Connect the agent to `http://127.0.0.1:16384/mcp`. `--http` or `ROBLOX_MCP_HTTP=true` enables the same mode. It uses stateless POST requests and ignores stale MCP session headers after a restart. GET/SSE sessions are not provided. The endpoint accepts loopback connections, including a local tunnel process. Choose the transport supported by the agent.

Run `npm test` for bridge and Windows updater regressions. Set `LUAU_CLI` to the official Luau CLI executable to include the runtime lifecycle tests. Compile `connector.luau` and `agent-runtime.luau` with `luau-compile --null` when changing executor code.
