import type { IncomingMessage, ServerResponse } from "http";
import { relayClients } from "../../../bridge/handlers/shared/communication.js";
import { getScriptMappingStatus } from "../../../bridge/handlers/shared/script-mapping.js";
import { getActiveClients } from "../../../bridge/handlers/shared/registry.js";
import { getScriptSourceIndex } from "../../../bridge/handlers/shared/script-source-store.js";
import { loadSemanticSettings, validateSemanticSettings } from "../../../semantic/settings.js";
import { getSemanticIndexStats } from "../../../semantic/vector-index.js";
import { getUpdateStatus } from "../../../update/checker.js";
import { isRiskModeEnabled } from "../../../bridge/risk-mode.js";

import { serverStartTime } from "../../../config.js";


export async function GET(_req: IncomingMessage, res: ServerResponse): Promise<void> {
  const active = getActiveClients();
  const settings = await loadSemanticSettings();
  const canReadSemanticStats = validateSemanticSettings(settings) === null;

  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(
    JSON.stringify({
      startedAt: serverStartTime,

      connected: active.length > 0,
      clientCount: active.length,
      role: "Primary",
      riskModeEnabled: isRiskModeEnabled(),
      relayClients: relayClients.size,
      update: getUpdateStatus(),
      clients: active.map((c) => {
        const scriptIndex = getScriptSourceIndex({
          clientId: c.clientId,
          placeId: c.placeId,
          jobId: c.jobId,
        });
        const semanticIndex = canReadSemanticStats
          ? getSemanticIndexStats(scriptIndex, settings)
          : { chunkCount: 0, embeddedChunks: 0 };

        return {
          clientId: c.clientId,
          username: c.username,
          userId: c.userId,
          displayName: c.displayName,
          placeId: c.placeId,
          gameId: c.gameId,
          jobId: c.jobId,
          placeName: c.placeName,
          executorName: c.executorName,
          executorVersion: c.executorVersion,
          robloxVersion: c.robloxVersion,
          platform: c.platform,
          transport: c.transport,
          scriptSync: {
            ...getScriptMappingStatus(c.clientId),
            hasFinishedMapping: scriptIndex.hasFinishedMapping,
            mappedSources: scriptIndex.mappedSources,
            processedSources: scriptIndex.processedSources,
            skippedSources: scriptIndex.skippedSources,
            sourcesToMap: scriptIndex.sourcesToMap,
          },
          semanticIndex,
        };
      }),
    })
  );
}
