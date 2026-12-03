/** Finds files by a glob pattern, walking the workspace itself. */

import fs from "fs/promises";
import type { Dirent } from "fs/promises";
import { optString, reqString, resolvePath } from "./types";
import type { Tool, ToolContext } from "./types";

/** Directories never worth descending into. */
const SKIPPED = new Set(["node_modules", ".git", ".nsh", "target", "dist", "build"]);

const MAX_RESULTS = 100;

/** Matches one path segment, where `*` is any run and `?` one character. */
function segmentMatch(pattern: string, text: string): boolean {
  const p = [...pattern];
  const s = [...text];
  let pi = 0;
  let si = 0;
  let star = -1;
  let mark = 0;
  while (si < s.length) {
    if (pi < p.length && (p[pi] === "?" || p[pi] === s[si])) {
      pi += 1;
      si += 1;
    } else if (pi < p.length && p[pi] === "*") {
      star = pi;
      mark = si;
      pi += 1;
    } else if (star >= 0) {
      pi = star + 1;
      mark += 1;
      si = mark;
    } else {
      return false;
    }
  }
  while (pi < p.length && p[pi] === "*") pi += 1;
  return pi === p.length;
}

/** Matches path parts from \`pi\` and \`si\`, where \`**\` spans segments. */
function matchParts(pattern: string[], pi: number, parts: string[], si: number): boolean {
  if (pi === pattern.length) return si === parts.length;
  if (pattern[pi] === "**") {
    if (pi + 1 === pattern.length) return true;
    for (let skip = si; skip <= parts.length; skip += 1) {
      if (matchParts(pattern, pi + 1, parts, skip)) return true;
    }
    return false;
  }
  if (si === parts.length) return false;
  if (!segmentMatch(pattern[pi], parts[si])) return false;
  return matchParts(pattern, pi + 1, parts, si + 1);
}

/** Matches a relative path against a glob: \`**\`, \`*\` and \`?\`. */
export function globMatch(pattern: string, path: string): boolean {
  const patternParts = pattern.split("/").filter((part) => part.length > 0);
  const pathParts = path.split("/").filter((part) => part.length > 0);
  return matchParts(patternParts, 0, pathParts, 0);
}

/** Collects matching files under \`root\`, sorted, at most MAX_RESULTS. */
async function collect(root: string, pattern: string): Promise<string[]> {
  const found: string[] = [];
  const stack: string[] = [""];
  while (stack.length > 0 && found.length < MAX_RESULTS) {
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
        if (SKIPPED.has(entry.name)) continue;
        stack.push(rel);
      } else if (globMatch(pattern, rel)) {
        found.push(rel);
        if (found.length >= MAX_RESULTS) break;
      }
    }
  }
  return found.sort();
}

export const glob: Tool = {
  name: "glob",
  description:
    "Finds files by glob pattern (supports **, * and ?), relative to the workspace. Skips node_modules, .git, .nsh, target, dist and build.",
  parameters: {
    type: "object",
    properties: {
      pattern: { type: "string", description: "The glob pattern, such as src/**/*.ts." },
      dir: { type: "string", description: "The directory to search in; defaults to the workspace root." },
    },
    required: ["pattern"],
    additionalProperties: false,
  },
  async run(args: Record<string, unknown>, ctx: ToolContext): Promise<string> {
    const pattern = reqString(args, "pattern").replace(/^[.][/]/, "");
    const root = resolvePath(ctx, optString(args, "dir", ".") || ".");
    const found = await collect(root, pattern);
    if (found.length === 0) return "(no matches)";
    const lines = found.slice(0, MAX_RESULTS);
    if (found.length >= MAX_RESULTS) lines.push("[truncated: at most " + MAX_RESULTS + " results]");
    return lines.join("\n");
  },
};

export default glob;