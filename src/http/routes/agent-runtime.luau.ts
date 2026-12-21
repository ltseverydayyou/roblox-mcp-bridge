import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { IncomingMessage, ServerResponse } from "http";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RUNTIME_PATH = path.resolve(__dirname, "../../agent-runtime.luau");

export async function GET(_req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    const source = await fs.readFile(RUNTIME_PATH, "utf8").catch(() => fs.readFile(path.resolve(__dirname, "../../../agent-runtime.luau"), "utf8"));
    res.writeHead(200, {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(source);
  } catch (error) {
    console.error("[agent-runtime.luau] Failed to read runtime:", error);
    res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Failed to load agent-runtime.luau");
  }
}
