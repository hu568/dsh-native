/** Reads a text file with line numbers, a window at a time. */

import fs from "fs/promises";
import { config } from "../config";
import { clipLines, optNumber, reqString, resolvePath } from "./types";
import type { Tool, ToolContext } from "./types";

/** Refuses files a context window cannot hold. */
const MAX_BYTES = 2 * 1024 * 1024;

/** Renders one line as `  12| text`. */
function numbered(index: number, text: string): string {
  const width = 5;
  const label = String(index);
  return " ".repeat(Math.max(0, width - label.length)) + label + "| " + text;
}

export const read: Tool = {
  name: "read",
  description:
    "Reads a text file and returns its lines numbered. Use offset (1-based) and limit to page through a long file.",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "The file to read, relative to the workspace." },
      offset: { type: "number", description: "The first line to return, 1-based." },
      limit: { type: "number", description: "How many lines to return; defaults to the configured read limit." },
    },
    required: ["path"],
    additionalProperties: false,
  },
  async run(args: Record<string, unknown>, ctx: ToolContext): Promise<string> {
    const target = resolvePath(ctx, reqString(args, "path"));
    const size = (await fs.stat(target)).size;
    if (size > MAX_BYTES) {
      throw new Error(
        "file is " +
          size +
          " bytes; refusing to read more than " +
          MAX_BYTES +
          " bytes; use offset/limit to page through the file",
      );
    }
    const text = await fs.readFile(target, { encoding: "utf8" });
    if (text.length === 0) return "(empty file)";
    const lines = text.split("\n");
    if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
    const total = lines.length;
    const offset = Math.max(1, Math.trunc(optNumber(args, "offset", 1)));
    const limit = Math.max(1, Math.trunc(optNumber(args, "limit", config.readLimit)));
    const start = offset - 1;
    const end = Math.min(total, start + limit);
    const body: string[] = [];
    for (let i = start; i < end; i += 1) body.push(numbered(i + 1, clipLines(lines[i], config.maxLineLength)));
    if (body.length === 0) return "(no lines: file has " + total + " lines)";
    if (end < total) {
      body.push("[truncated: showing lines " + (start + 1) + "-" + end + " of " + total + "]");
    }
    return body.join("\n");
  },
};

export default read;