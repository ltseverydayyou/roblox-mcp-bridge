import type { WebSocket } from "ws";
import {
  relayClients,
  relayRequestOrigin,
  requestToClientId,
  cancelRequest,
  SendArbitraryDataToClient,
  BridgeError,
} from "../../bridge/handlers/shared/communication.js";
import {
  formatActiveClientListForTool,
  getActiveClients,
  resolveTargetClient,
} from "../../bridge/handlers/shared/registry.js";

interface RelayMessage {
  id?: string;
  type?: string;
  targetClientId?: string;
  [key: string]: unknown;
}

export function WS(ws: WebSocket): void {
  console.error(`[Primary] Relay client connected. Total: ${relayClients.size + 1}`);
  relayClients.add(ws);

  ws.on("message", (rawData) => {
    try {
      const message: RelayMessage = JSON.parse(rawData.toString());

      if (message.type === "cancel-request") {
        const id = String(message.cancelId ?? "");
        if (relayRequestOrigin.get(id) === ws) cancelRequest(id);
        return;
      }

      // Relay-level request handled directly by the primary.
      if (message.type === "list-clients" && message.id) {
        ws.send(
          JSON.stringify({
            id: message.id,
            output: formatActiveClientListForTool(),
            data: { clients: getActiveClients().map(({ ws, pendingHttpCommands, pendingPollResolve, ...client }) => client) },
          })
        );
        return;
      }

      if (message.type === "set-active-client" && message.id) {
        const requestedClientId =
          typeof message.targetClientId === "string" ? message.targetClientId : "";
        const target = resolveTargetClient(requestedClientId);
        if (!target) {
          ws.send(
            JSON.stringify({
              id: message.id,
              output: undefined,
              error: `Invalid or inactive client ID: ${requestedClientId}. Use list-clients to get active client IDs.`,
            })
          );
          return;
        }

        ws.send(
          JSON.stringify({
            id: message.id,
            output:
              `Active client set to ${target.clientId} ` +
              `(${target.username} @ ${target.placeName}, ${target.transport}).`,
            clientId: target.clientId,
          })
        );
        return;
      }

      if (message.id && requestToClientId.has(message.id)) {
        ws.send(JSON.stringify({ id: message.id, error: "This request ID is already in flight.", code: "DUPLICATE_REQUEST" }));
        return;
      }
      if (message.id) {
        relayRequestOrigin.set(message.id, ws);
      }

      const targetClientId = message.targetClientId;
      if (targetClientId) {
        delete message.targetClientId;
      }

      const target = resolveTargetClient(targetClientId);
      if (target) {
        try { SendArbitraryDataToClient(String(message.type), message, message.id, target.clientId); }
        catch (error) {
          if (message.id) relayRequestOrigin.delete(message.id);
          ws.send(JSON.stringify({ id: message.id, error: String(error), code: error instanceof BridgeError ? error.code : "SEND_FAILED" }));
        }
      } else if (message.id) {
        relayRequestOrigin.delete(message.id);
        ws.send(
          JSON.stringify({
            id: message.id,
            output: undefined,
            error: "No active Roblox client connected.",
          })
        );
      }
    } catch (e) {
      console.error("[Primary] Error parsing relay message:", e);
    }
  });

  ws.on("close", () => {
    relayClients.delete(ws);
    console.error(`[Primary] Relay client disconnected. Total: ${relayClients.size}`);
    for (const [id, origin] of relayRequestOrigin.entries()) {
      if (origin === ws) cancelRequest(id);
    }
  });

  ws.on("error", (err) => {
    console.error("[Primary] Relay client error:", err.message);
    relayClients.delete(ws);
  });
}
