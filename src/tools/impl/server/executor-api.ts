import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { requestContext } from "../../../bridge/request-context.js";
import { registerBridgeTool } from "../../register.js";
import { toolTextResponse } from "../../factory.js";
import { readReferenceBody } from "./roblox-api-resources.js";

const indexUrl = "https://raw.githubusercontent.com/ltseverydayyou/ltseverydayyou.github.io/main/scripts/executor-api-docs.json";
const maxBytes = 32 * 1024;
const indexSchema = z.object({
  schemaVersion: z.literal(1),
  sources: z.array(z.object({
    id: z.string().max(64).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
    name: z.string().trim().min(1).max(64).regex(/^[^\x00-\x1f\x7f]+$/),
    kind: z.enum(["standard", "executor"]),
    url: z.string().max(1024).refine((value) => {
      if (!value.startsWith("https://") || /[\x00-\x20\x7f]/.test(value)) return false;
      try {
        const url = new URL(value);
        return url.protocol === "https:" && !url.username && !url.password;
      } catch {
        return false;
      }
    }),
  })).min(1).max(60),
});

function indexError(code: string, message: string) {
  return {
    ...toolTextResponse(message, {}, true),
    structuredContent: { data: { code, message, indexUrl } },
  };
}

function key(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export default function register(server: McpServer): void {
  registerBridgeTool(server, "get-exploit-api", {
    title: "Find executor documentation",
    description: "Return links from the executor docs index. Use executor to filter by name or ID.",
    inputSchema: z.object({
      executor: z.string().trim().min(1).max(64).optional().describe("Executor or standard name, for example Project Real."),
    }),
    hostOnly: true,
  }, async ({ executor }) => {
    const controller = new AbortController();
    const signal = requestContext()?.signal;
    const cancel = () => controller.abort(signal?.reason);
    const timer = setTimeout(() => controller.abort(), 5000);
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) cancel();

    let text: string;
    try {
      const response = await fetch(indexUrl, {
        signal: controller.signal,
        redirect: "error",
        headers: { Accept: "application/json" },
      });
      if (!response.ok) {
        return indexError("DOCS_INDEX_UNAVAILABLE", `GitLab returned HTTP ${response.status} for the documentation index.`);
      }
      ({ text } = await readReferenceBody(response, maxBytes));
    } catch {
      return indexError("DOCS_INDEX_UNAVAILABLE", "Could not read the GitLab documentation index. Retry or open the index URL.");
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      controller.abort();
    }

    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return indexError("DOCS_INDEX_INVALID", "The documentation index returned invalid JSON.");
    }
    const parsed = indexSchema.safeParse(json);
    if (!parsed.success) {
      return indexError("DOCS_INDEX_INVALID", "The documentation index does not match schema version 1.");
    }

    const { sources } = parsed.data;
    const query = executor === undefined ? undefined : key(executor);
    const matches = query === undefined ? sources : sources.filter((source) =>
      query.length > 0 && (key(source.id).includes(query) || key(source.name).includes(query))
    );
    const listed = matches.map(({ name, url }) => `${name} — ${url}`).join("\n");
    const message = listed || `No documentation links match "${executor}". Call with an empty object to list available sources.`;
    return {
      ...toolTextResponse(message),
      structuredContent: { data: { indexUrl, sources: matches } },
    };
  });
}
