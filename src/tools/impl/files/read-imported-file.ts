import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { getChatGptUploadDirectory } from "../../../files/chatgpt-file.js";
import { registerBridgeTool } from "../../register.js";
import { toolTextResponse } from "../../factory.js";
import { decodeChatGptLuauSource, normalizeChatGptLuauSource } from "./execute-chatgpt-luau.js";

const maxBytes = 2 * 1024 * 1024;
const maxLineChars = 500;
const pageChars = 5000;
const stagedName = /^[^<>:"/\\|?*\x00-\x1f]+-[a-f0-9]{10}\.(?:lua|luau|txt)$/i;

function fileError(code: string, message: string): never {
  throw Object.assign(new Error(message), { code });
}

async function readStagedFile(localPath: string, sha256: string): Promise<Uint8Array> {
  const root = getChatGptUploadDirectory();
  const name = path.relative(root, localPath);
  if (!path.isAbsolute(localPath) || !stagedName.test(name)) {
    fileError("INVALID_IMPORTED_FILE", "Use the localPath of a Lua, Luau, or text attachment returned by import-chatgpt-files.");
  }

  const target = path.join(root, name);
  const listed = await fs.lstat(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") fileError("IMPORTED_FILE_MISSING", "The staged file is missing on this bridge. Import it again.");
    throw error;
  });
  if (!listed.isFile() || listed.nlink !== 1) {
    fileError("INVALID_IMPORTED_FILE", "The imported path must be a regular file in the staging directory.");
  }

  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
  const handle = await fs.open(target, flags);
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.nlink !== 1 || opened.ino !== listed.ino || opened.dev !== listed.dev) {
      fileError("IMPORTED_FILE_CHANGED", "The staged file changed while opening. Import it again.");
    }
    if (opened.size > maxBytes) {
      fileError("IMPORTED_FILE_TOO_LARGE", "The staged file exceeds the 2 MiB text preview limit.");
    }

    const buffer = Buffer.alloc(opened.size + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    const bytes = buffer.subarray(0, length);
    if (length !== opened.size || createHash("sha256").update(bytes).digest("hex") !== sha256) {
      fileError("IMPORTED_FILE_CHANGED", "The file does not match the imported SHA-256. Import it again or check the hash.");
    }
    return bytes;
  } finally {
    await handle.close();
  }
}

export default function register(server: McpServer): void {
  registerBridgeTool(server, "read-imported-file", {
    title: "Read lines from an imported file",
    description: "Read a bounded line range from an imported Lua, Luau, or text file using its path and SHA-256.",
    inputSchema: z.object({
      localPath: z.string().min(1).max(2048).describe("Exact localPath returned by import-chatgpt-files."),
      sha256: z.string().regex(/^[a-f0-9]{64}$/i).transform((hash) => hash.toLowerCase()).describe("SHA-256 returned with that path."),
      startLine: z.number().int().min(1).optional().default(1).describe("First line to read, counting from one."),
      lineCount: z.number().int().min(1).max(100).optional().default(40).describe("Maximum lines to return."),
    }),
    hostOnly: true,
    annotations: { openWorldHint: false },
  }, async ({ localPath, sha256, startLine, lineCount }) => {
    const { source, encoding } = decodeChatGptLuauSource(await readStagedFile(localPath, sha256));
    const plain = normalizeChatGptLuauSource(source);
    if (plain.includes("\x00")) fileError("INVALID_IMPORTED_FILE", "The file contains binary data.");

    const lines = plain === "" ? [] : plain.split("\n");
    const rows: { line: number; text: string; truncated: boolean }[] = [];
    const end = Math.min(lines.length, startLine + lineCount - 1);
    let chars = 0;
    for (let line = startLine; line <= end; line++) {
      const value = lines[line - 1];
      const truncated = value.length > maxLineChars;
      const text = truncated ? value.slice(0, maxLineChars) + "…" : value;
      chars += text.length + String(line).length + 3;
      if (chars > pageChars) break;
      rows.push({ line, text, truncated });
    }

    const nextLine = startLine + rows.length <= lines.length ? startLine + rows.length : null;
    const listing = rows.map(({ line, text }) => `${line} | ${text}`).join("\n");
    const continuation = nextLine === null ? "" : `\nNext startLine: ${nextLine}`;
    const message = `${path.basename(localPath)} (${lines.length} lines, ${encoding})\n${listing || "No lines in this range."}${continuation}`;
    return {
      ...toolTextResponse(message),
      structuredContent: { data: { localPath, encoding, totalLines: lines.length, lines: rows, nextLine } },
    };
  });
}
