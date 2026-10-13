import type { WebSocket } from "ws";
import { handleRobloxResponse, isCommandLive } from "../../bridge/handlers/shared/communication.js";
import {
  getClientIdByWs,
  getClientById,
  registerClient,
  detachClientSocket,
} from "../../bridge/handlers/shared/registry.js";
import type { RobloxResponse } from "../../bridge/types.js";

interface RegisterMessage {
  type: "register";
  username?: string;
  userId?: number;
  displayName?: string;
  placeId?: number;
  gameId?: number;
  jobId?: string;
  placeName?: string;
  executorName?: string;
  executorVersion?: string;
  robloxVersion?: string;
  platform?: string;
  sessionId?: string;
  transportId?: string;
  connectorVersion?: string;
  protocolVersion?: number;
  ready?: boolean;
  supportedTools?: string[];
}

export function WS(ws: WebSocket): void {
  ws.on("message", (rawData) => {
    try {
      const data = JSON.parse(rawData.toString()) as RegisterMessage | RobloxResponse;

      if ((data as RegisterMessage).type === "register") {
        const info = data as RegisterMessage;
        const clientId = registerClient({
          username: info.username || "Unknown",
          userId: info.userId || 0,
          displayName: info.displayName,
          placeId: info.placeId || 0,
          gameId: info.gameId,
          jobId: info.jobId || "",
          placeName: info.placeName || "Unknown",
          executorName: info.executorName,
          executorVersion: info.executorVersion,
          robloxVersion: info.robloxVersion,
          platform: info.platform,
          sessionId: info.sessionId,
          transportId: info.transportId,
          connectorVersion: info.connectorVersion,
          protocolVersion: info.protocolVersion,
          ready: info.ready,
          supportedTools: info.supportedTools,
          transport: "ws",
          ws,
        });
        ws.send(JSON.stringify({ type: "registered", clientId }));
        const client = getClientById(clientId);
        if (info.ready !== false && client?.ws === ws) {
          while (client.pendingHttpCommands.length > 0) {
            const message = client.pendingHttpCommands[0]!;
            if (isCommandLive(message)) ws.send(message);
            client.pendingHttpCommands.shift();
          }
        }
        return;
      }

      const clientId = getClientIdByWs(ws);
      if (!clientId) return;
      if ((data as { type?: string }).type === "heartbeat") {
        ws.send(JSON.stringify({ type: "heartbeat-ack" }));
        return;
      }
      handleRobloxResponse(data as RobloxResponse, clientId);
    } catch (e) {
      console.error("[Primary] Error parsing Roblox WS message:", e);
    }
  });

  ws.on("close", () => {
    detachClientSocket(ws);
    console.error("[Primary] Roblox client disconnected.");
  });

  ws.on("error", (error) => {
    console.error("[Primary] Roblox WebSocket error:", error.message);
    detachClientSocket(ws);
    ws.terminate();
  });
}
