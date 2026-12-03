/** Searches file contents, with grep when available and a plain walk otherwise. */

import fs from "fs/promises";
import type { Dirent } from "fs/promises";
import process from "process";
import { config } from "../config";
import { clipLines, optString, reqString, resolvePath } from "./types";
import type { Tool, ToolContext } from "./types";

/** Directories never worth walking. */
const SKIPPED = new Set(["node_modules", ".git", ".nsh", "target", "dist", "build"]);

const MAX_RESULTS = 100;

/** The include glob grep takes from a bare suffix. */
function includeArg(include: string): string[] {
  if (include.length === 0) return [];
  if (include.includes("*")) return ["--include=" + include];
  return ["--include=*" + (include.startsWith(".") ? include : "." + include)];
}

/** Keeps the first MAX_RESULTS lines, marking the cut. */
function capLines(lines: string[]): string {
  const clipped = lines.map((line) => clipLines(line, config.maxLineLength));
  if (clipped.length === 0) return "(no matches)";
  if (clipped.length <= MAX_RESULTS) return clipped.join("\n");
  return clipped.slice(0, MAX_RESULTS).join("\n") + "\n[truncated: first " + MAX_RESULTS + " matches]";
}

/** The pure-JavaScript search: recursive walk, RegExp per line. */
async function searchTree(root: string, pattern: RegExp, include: string): Promise<string[]> {
  const lines: string[] = [];
  const stack: string[] = [""];
  while (stack.length > 0 && lines.length < MAX_RESULTS) {
    const dir = stack.pop() as string;
    const full = dir.length === 0 ? root : root + "/" + dir;
    let entries: Dirent[];
    try {
      entries = await fs.readdir(full, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const rel = dir.length === 0 ? entry.name : dir + "/" + entry.name;
      if (entry.isDirectory()) {
        if (!SKIPPED.has(entry.name)) stack.push(rel);
        continue;
      }
      if (include.length > 0 && !entry.name.endsWith(include.startsWith(".") ? include : "." + include)) continue;
      let text: string;
      try {
        text = await fs.readFile(full + "/" + entry.name, { encoding: "utf8" });
      } catch {
        continue;
      }
      if (text.includes("\u0000")) continue;
      const fileLines = text.split("\n");
      for (let i = 0; i < fileLines.length && lines.length < MAX_RESULTS; i += 1) {
        if (pattern.test(fileLines[i])) {
          pattern.lastIndex = 0;
          lines.push(rel + ":" + (i + 1) + ":" + fileLines[i]);
        }
      }
    }
  }
  return lines;
}

export const grep: Tool = {
  name: "grep",
  description:
    "Searches file contents with a regular expression and returns path:line:text. Set path to narrow the search; include to filter by suffix.",
  parameters: {
    type: "object",
    properties: {
      pattern: { type: "string", description: "The regular expression to look for." },
      path: { type: "string", description: "The file or directory to search; defaults to the workspace root." },
      include: { type: "string", description: "Only search files with this suffix, such as .ts." },
    },
    required: ["pattern"],
    additionalProperties: false,
  },
  async run(args: Record<string, unknown>, ctx: ToolContext): Promise<string> {
    const pattern = reqString(args, "pattern");
    const include = optString(args, "include", "");
    const root = resolvePath(ctx, optString(args, "path", ".") || ".");
    try {
      const result = await process.run(
        "grep",
        ["-rn", "--binary-files=without-match", "-e", pattern, ...includeArg(include), "--", root],
      );
      if (result.code === 0) return capLines(result.stdout.split("\n").filter((line) => line.length > 0));
      if (result.code === 1) return "(no matches)";
    } catch {
      // No grep on this host, or it refused: the walk answers instead.
    }
    const re = new RegExp(pattern);
    return capLines(await searchTree(root, re, include));
  },
};

export default grep;