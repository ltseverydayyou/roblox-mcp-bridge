import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("saved risk mode authorizes MCP commands at delivery and keeps dashboard confirmation separate", async () => {
  const directory = mkdtempSync(join(tmpdir(), "roblox-mcp-risk-"));
  const settings = join(directory, "risk-mode");
  process.env.ROBLOX_MCP_RISK_MODE_FILE = settings;
  const { SendArbitraryDataToClient, handleRobloxResponse, prepareClientCommand, resetPrimaryState, takeHttpCommands } = await import("../dist/bridge/handlers/shared/communication.js");
  const { registerClient, getClientById, resetRegistry } = await import("../dist/bridge/handlers/shared/registry.js");
  const { withRequestContext } = await import("../dist/bridge/request-context.js");
  const { executorRiskError } = await import("../dist/tools/factory.js");
  const clientId = registerClient({
    username: "Test", userId: 1, placeId: 1, jobId: "test", placeName: "Test", transport: "http",
  });
  const client = getClientById(clientId);
  const source = "return getgc()";
  const send = (data = {}, useSavedRisk = true) => withRequestContext({ useSavedRisk }, () =>
    SendArbitraryDataToClient("get-data-by-code", { source, ...data }, undefined, clientId)
  );
  const poll = (message = takeHttpCommands(client)[0]) => {
    const command = JSON.parse(prepareClientCommand(message));
    handleRobloxResponse({ id: command.id, output: "Test result" }, clientId);
    return command;
  };

  try {
    assert.equal((await executorRiskError(source))?.isError, true);
    send();
    assert.equal(poll().userConfirmedRisk, undefined);

    writeFileSync(settings, "true");
    assert.equal(await executorRiskError(source), undefined);
    send();
    const authorized = poll();
    assert.equal(authorized.userConfirmedRisk, true);
    assert.equal(authorized.useSavedRisk, undefined);

    send({ useSavedRisk: true }, false);
    assert.equal(poll().userConfirmedRisk, undefined);

    send();
    const [queued] = takeHttpCommands(client);
    writeFileSync(settings, "false");
    assert.equal(poll(queued).userConfirmedRisk, undefined);
    send({ userConfirmedRisk: true });
    assert.equal(poll().userConfirmedRisk, true);
  } finally {
    resetPrimaryState();
    resetRegistry();
    delete process.env.ROBLOX_MCP_RISK_MODE_FILE;
    rmSync(directory, { recursive: true, force: true });
  }
});
