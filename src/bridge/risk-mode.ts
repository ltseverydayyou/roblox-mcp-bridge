import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const settingsFile = process.env.ROBLOX_MCP_RISK_MODE_FILE || join(homedir(), ".roblox-mcp", "risk-mode");

export function isRiskModeEnabled(): boolean {
  try {
    return readFileSync(settingsFile, "utf8").trim() === "true";
  } catch {
    return false;
  }
}

export function riskModeSummary(enabled: boolean): string {
  return enabled
    ? "Risk mode: ON. The bridge owner has authorized risky executor methods. Omit userConfirmedRisk."
    : "Risk mode: OFF. Explicit user confirmation is required for risky executor methods.";
}
