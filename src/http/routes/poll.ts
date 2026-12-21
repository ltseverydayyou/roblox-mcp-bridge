import { prepareClientCommand, takeHttpCommands } from "../../bridge/handlers/shared/communication.js";
import type { IncomingMessage, ServerResponse } from "http";
import { getClientById } from "../../bridge/handlers/shared/registry.js";
import { HTTP_POLL_TIMEOUT } from "../../config.js";

function sendCommands(res: ServerResponse, commands: string[]): void {
  res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end("[" + commands.map(message => prepareClientCommand(message)).join(",") + "]");
}

export function GET(_req: IncomingMessage, res: ServerResponse, url: URL): void {
  const clientId = url.searchParams.get("clientId");
  if (!clientId) {
    res.writeHead(400);
    res.end("Missing clientId query parameter");
    return;
  }

  const client = getClientById(clientId);
  if (!client) {
    res.writeHead(404);
    res.end("Unknown clientId");
    return;
  }
  if (client.transport !== "http" || (client.transportId && url.searchParams.get("transportId") !== client.transportId)) {
    res.writeHead(409);
    res.end("Transport replaced; register again");
    return;
  }

  client.lastHttpPoll = Date.now();
  client.pendingPollResolve?.([]);

  if (client.pendingHttpCommands.length > 0) {
    const commands = takeHttpCommands(client);
    sendCommands(res, commands);
    return;
  }

  let done = false;
  const closed = (): void => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    if (client.pendingPollResolve === finish) client.pendingPollResolve = null;
  };
  const finish = (commands: string[]): void => {
    if (done) return;
    if (res.destroyed || res.writableEnded) {
      if (commands.length > 0) client.pendingHttpCommands.unshift(...commands);
      closed();
      return;
    }
    done = true;
    clearTimeout(timer);
    res.removeListener("close", closed);
    if (client.pendingPollResolve === finish) client.pendingPollResolve = null;
    client.lastHttpPoll = Date.now();
    if (commands.length === 0) {
      res.writeHead(204, { "Cache-Control": "no-store" });
      res.end();
      return;
    }
    sendCommands(res, commands);
  };

  const requestedWait = Number(url.searchParams.get("waitMs") ?? HTTP_POLL_TIMEOUT);
  const waitMs = Number.isFinite(requestedWait) ? Math.max(100, Math.min(HTTP_POLL_TIMEOUT, requestedWait)) : HTTP_POLL_TIMEOUT;
  const timer = setTimeout(() => finish([]), waitMs);
  client.pendingPollResolve = finish;
  res.once("close", closed);
}
