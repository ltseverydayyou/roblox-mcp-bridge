import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { WebSocket } from "ws";
import { GET as poll } from "../dist/http/routes/poll.js";
import { POST as register } from "../dist/http/routes/register.js";
import { POST as respond } from "../dist/http/routes/respond.js";
import { WS as attachSocket } from "../dist/http/routes/_ws-fallback.js";
import { HTTP_POLL_TIMEOUT } from "../dist/config.js";
import { registerClient, getClientById, getActiveClients, resolveTargetClient, resetRegistry, detachClientSocket, setActiveClientId, getActiveClientId } from "../dist/bridge/handlers/shared/registry.js";
import { SendArbitraryDataToClient, GetResponseOfIdFromClient, resetPrimaryState, setInstanceRole } from "../dist/bridge/handlers/shared/communication.js";

class Socket extends EventEmitter {
  readyState = WebSocket.OPEN;
  sent = [];
  send(text) { this.sent.push(JSON.parse(text)); }
  close() { this.readyState = WebSocket.CLOSED; this.emit("close"); }
  terminate() { this.close(); }
}

const info = { username: "Fixture", userId: 1, placeId: 2, jobId: "job", placeName: "Fixture", sessionId: "session", ready: true };

test.beforeEach(() => { setInstanceRole("primary"); resetPrimaryState(); resetRegistry(); });
test.afterEach(() => { resetPrimaryState(); resetRegistry(); });

test("a closed WebSocket resumes the same selected client and queued response over HTTP", async () => {
  const socket = new Socket();
  attachSocket(socket);
  socket.emit("message", JSON.stringify({ ...info, type: "register", transportId: "ws-link" }));
  const id = socket.sent[0].clientId;
  setActiveClientId(id);
  const req = SendArbitraryDataToClient("get-game-info", {}, "in-flight", id);
  const pending = GetResponseOfIdFromClient(req);
  socket.close();
  assert.equal(getClientById(id).ws, undefined);
  assert.equal(resolveTargetClient(id), null);
  assert.deepEqual(getActiveClients(), []);
  const resumed = registerClient({ ...info, transport: "http", transportId: "http-link" });
  assert.equal(resumed, id);
  assert.equal(getActiveClientId(), id);
  const { handleRobloxResponse } = await import("../dist/bridge/handlers/shared/communication.js");
  handleRobloxResponse({ id: req, output: "completed", clientId: id }, id);
  assert.equal((await pending).output, "completed");
});

test("stale socket close, response, and error events cannot remove the replacement", () => {
  const old = new Socket();
  attachSocket(old);
  old.emit("message", JSON.stringify({ ...info, type: "register" }));
  const id = old.sent[0].clientId;
  const replacement = new Socket();
  attachSocket(replacement);
  replacement.emit("message", JSON.stringify({ ...info, type: "register", transportId: "new-link" }));
  old.emit("close");
  old.emit("message", JSON.stringify({ id: "stale", output: "stale" }));
  old.emit("error", new Error("late native failure"));
  assert.equal(replacement.sent[0].clientId, id);
  assert.equal(getClientById(id).ws, replacement);
  assert.equal(resolveTargetClient(id).ws, replacement);
  detachClientSocket(old);
  assert.equal(getClientById(id).ws, replacement);
});

test("application heartbeat stays out of tool dispatch and socket errors detach safely", () => {
  const socket = new Socket();
  attachSocket(socket);
  socket.emit("message", JSON.stringify({ ...info, type: "register" }));
  const id = socket.sent[0].clientId;
  socket.emit("message", JSON.stringify({ type: "heartbeat" }));
  assert.deepEqual(socket.sent[1], { type: "heartbeat-ack" });
  socket.emit("error", new Error("executor disconnected"));
  assert.ok(getClientById(id));
  assert.equal(resolveTargetClient(id), null);
});

test("HTTP clients remain selectable across a long-poll timeout and its retry gap", () => {
  const id = registerClient({ ...info, transport: "http" });
  getClientById(id).lastHttpPoll = Date.now() - HTTP_POLL_TIMEOUT - 500;
  assert.equal(resolveTargetClient(id).clientId, id);
  getClientById(id).lastHttpPoll = Date.now() - HTTP_POLL_TIMEOUT * 4;
  assert.equal(resolveTargetClient(id), null);
});

test("HTTP to WebSocket switching drains undelivered commands once after readiness", () => {
  const id = registerClient({ ...info, transport: "http", transportId: "http-link" });
  SendArbitraryDataToClient("get-game-info", {}, "handoff", id);
  const socket = new Socket();
  attachSocket(socket);
  socket.emit("message", JSON.stringify({ ...info, type: "register", ready: false }));
  assert.equal(getClientById(id).pendingHttpCommands.length, 1);
  assert.equal(socket.sent.filter(message => message.id === "handoff").length, 0);
  socket.emit("message", JSON.stringify({ ...info, type: "register", ready: true }));
  assert.equal(getClientById(id).pendingHttpCommands.length, 0);
  assert.equal(socket.sent.filter(message => message.id === "handoff").length, 1);
  socket.emit("message", JSON.stringify({ ...info, type: "register", ready: true }));
  assert.equal(socket.sent.filter(message => message.id === "handoff").length, 1);
});

test("a failed WebSocket handoff keeps the unsent command for HTTP fallback", () => {
  const id = registerClient({ ...info, transport: "http" });
  SendArbitraryDataToClient("get-game-info", {}, "unsent", id);
  const socket = new Socket();
  const send = socket.send.bind(socket);
  socket.send = text => {
    if (JSON.parse(text).id === "unsent") throw new Error("socket send failed");
    send(text);
  };
  attachSocket(socket);
  socket.emit("message", JSON.stringify({ ...info, type: "register" }));
  assert.equal(getClientById(id).pendingHttpCommands.length, 1);
  assert.equal(registerClient({ ...info, transport: "http" }), id);
  assert.equal(JSON.parse(getClientById(id).pendingHttpCommands[0]).id, "unsent");
});

test("real HTTP long polls survive request completion, release on abort, and recover after registration", async () => {
  const id = registerClient({ ...info, transport: "http", transportId: "first" });
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    if (url.pathname === "/poll") poll(req, res, url);
    else if (url.pathname === "/register") void register(req, res);
    else if (url.pathname === "/respond") void respond(req, res);
    else { res.writeHead(404); res.end(); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const waitFor = async predicate => {
    for (let n = 0; n < 100; n++) {
      if (predicate()) return;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.fail("poll waiter did not reach its expected state");
  };
  const url = link => `${base}/poll?clientId=${id}&transportId=${link}&waitMs=1000`;
  try {
    const waiting = fetch(url("first"), { signal: AbortSignal.timeout(3000) });
    await waitFor(() => getClientById(id).pendingPollResolve);
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.ok(getClientById(id).pendingPollResolve, "completed incoming request cleared the outgoing long poll");
    SendArbitraryDataToClient("get-game-info", {}, "delivered", id);
    assert.equal((await (await waiting).json())[0].id, "delivered");
    const empty = await fetch(`${url("first")}&waitMs=100`, { signal: AbortSignal.timeout(3000) });
    assert.equal(empty.status, 204);
    assert.equal(getClientById(id).pendingPollResolve, null);

    const abort = new AbortController();
    const cancelled = fetch(url("first"), { signal: abort.signal }).catch(error => error);
    await waitFor(() => getClientById(id).pendingPollResolve);
    abort.abort();
    await cancelled;
    await waitFor(() => getClientById(id).pendingPollResolve === null);
    SendArbitraryDataToClient("get-game-info", {}, "after-abort", id);
    assert.equal((await (await fetch(url("first"))).json())[0].id, "after-abort");

    const prior = fetch(url("first"), { signal: AbortSignal.timeout(3000) });
    await waitFor(() => getClientById(id).pendingPollResolve);
    const registered = await fetch(`${base}/register`, { method: "POST", body: JSON.stringify({ ...info, transportId: "second" }) });
    assert.equal((await registered.json()).clientId, id);
    assert.equal((await prior).status, 204);
    assert.equal((await fetch(url("first"))).status, 409);
    assert.equal(getClientById(id).pendingPollResolve, null);
    SendArbitraryDataToClient("get-game-info", {}, "after-register", id);
    assert.equal((await (await fetch(url("second"))).json())[0].id, "after-register");
    assert.equal((await fetch(`${base}/poll?clientId=missing`)).status, 404);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
