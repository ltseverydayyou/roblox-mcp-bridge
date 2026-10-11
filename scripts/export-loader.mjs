import fs from "node:fs";
import { buildLoaderSnippet } from "../src/shared/connector-snippet.mjs";

const args = process.argv.slice(2);
const value = (flag) => args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined;
const source = buildLoaderSnippet(value("--address"));
const output = value("--output");
if (output) fs.writeFileSync(output, source, "utf8");
else process.stdout.write(source);
