/**
 * Lists one directory the way pi's `ls` does: alphabetical, a trailing `/`
 * marks a directory, dotfiles included, 500 entries by default.
 *
 * This replaced the tree-shaped `list` tool: pi has no recursion, and the
 * model can walk deeper with another call now that it knows what is there.
 */

import type { DirentLike, FsLike } from "../fs";
import { fsOf, optNumber, optText, resolvePath } from "./types";
import type { Tool, ToolContext } from "./types";
import { clipHead, formatSize, MAX_BYTES, MAX_LINES } from "./clip";

/** pi's ls default: how many entries one call returns. */
const DEFAULT_LIMIT = 500;

/** Alphabetical, case-insensitive, as pi sorts. */
function order(entries: DirentLike[]): DirentLike[] {
  return [...entries].sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
}

/** One entry with pi's trailing `/` for directories; `null` when it cannot be stat'ed. */
async function describe(fs: FsLike, dir: string, entry: DirentLike): Promise<string | null> {
  if (entry.isDirectory()) return entry.name + "/";
  // nsh's dirents only know "directory" or not, so as pi does, every other
  // entry is stat'ed: a symlink to a directory is marked like one, and a
  // dangling link is left out.
  try {
    const target = await fs.stat(dir + "/" + entry.name);
    return target.isDirectory() ? entry.name + "/" : entry.name;
  } catch {
    return null;
  }
}

export const ls: Tool = {
  name: "ls",
  description:
    "Lists a directory: entries sorted alphabetically, directories marked with a trailing '/', dotfiles included. Output is truncated to " +
    DEFAULT_LIMIT +
    " entries or " +
    formatSize(MAX_BYTES) +
    " (whichever is hit first).",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "The directory to list; defaults to the workspace root." },
      limit: { type: "number", description: "How many entries to return at most; defaults to " + DEFAULT_LIMIT + "." },
    },
    additionalProperties: false,
  },
  async run(args: Record<string, unknown>, ctx: ToolContext): Promise<string> {
    const target = resolvePath(ctx, optText(args, "path", ".") || ".");
    const limit = Math.max(1, Math.floor(optNumber(args, "limit", DEFAULT_LIMIT)));
    const fs = fsOf(ctx);
    let info;
    try {
      info = await fs.stat(target);
    } catch {
      throw new Error("Path not found: " + target);
    }
    if (!info.isDirectory()) throw new Error("Not a directory: " + target);
    let entries: DirentLike[];
    try {
      entries = await fs.readdir(target);
    } catch (err) {
      throw new Error("Cannot read directory: " + (err instanceof Error ? err.message : String(err)));
    }
    const names: string[] = [];
    let reachedLimit = false;
    for (const entry of order(entries)) {
      if (names.length >= limit) {
        reachedLimit = true;
        break;
      }
      const name = await describe(fs, target, entry);
      // As pi: an entry that cannot be stat'ed is left out rather than shown wrong.
      if (name !== null) names.push(name);
    }
    if (names.length === 0) return "(empty directory)";
    const clipped = clipHead(names.join("\n"), { maxLines: MAX_LINES });
    const notices: string[] = [];
    if (reachedLimit) notices.push("truncated: " + limit + " entries limit reached. Use limit=" + limit * 2 + " for more");
    if (clipped.truncated) notices.push("truncated: output clipped at " + formatSize(MAX_BYTES));
    if (notices.length === 0) return clipped.text;
    return clipped.text + "\n\n[" + notices.join(". ") + "]";
  },
};

export default ls;
