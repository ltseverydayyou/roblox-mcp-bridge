import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";

const next = new URL("./publish-github-release.mjs", import.meta.url);
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url)
  process.argv[1] = fileURLToPath(next);
const api = await import(next.href);
export const publishFiles = api.publishFiles;
