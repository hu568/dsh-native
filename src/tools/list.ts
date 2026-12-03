/** Lists a directory as an indented tree, a few levels deep. */

import fs from "fs/promises";
import { optNumber } from "./types";
import type { Dirent } from "fs/promises";
import { optText, resolvePath } from "./types";
import type { Tool, ToolContext } from "./types";

const MAX_DEPTH = 3;

/** Sorts entries: directories first, then by name. */
function order(entries: Dirent[]): Dirent[] {
  return [...entries].sort((a, b) => {
    const aDir = a.isDirectory();
    const bDir = b.isDirectory();
    if (aDir !== bDir) return aDir ? -1 : 1;
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });
}

/** Appends one directory's entries, recursing while `depth` allows. */
async function walk(dir: string, depth: number, indent: string, out: string[]): Promise<void> {
  let entries: Dirent[];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    out.push(indent + "[unreadable]");
    return;
  }
  const sorted = order(entries);
  if (sorted.length === 0 && depth <= 0) out.push(indent + "[empty]");
  for (const entry of sorted) {
    if (entry.isDirectory()) {
      out.push(indent + entry.name + "/");
      if (depth > 0) await walk(dir + "/" + entry.name, depth - 1, indent + "  ", out);
    } else {
      out.push(indent + entry.name);
    }
  }
}

export const list: Tool = {
  name: "list",
  description: "Lists a directory as a tree, directories first. depth defaults to 1 and stops at 3.",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "The directory to list; defaults to the workspace root." },
      depth: { type: "number", description: "How many levels to descend, 1 to 3. Defaults to 1." },
    },
    additionalProperties: false,
  },
  async run(args: Record<string, unknown>, ctx: ToolContext): Promise<string> {
    const target = resolvePath(ctx, optText(args, "path", ".") || ".");
    const requested = Math.trunc(optNumber(args, "depth", 1));
    const depth = Math.min(MAX_DEPTH, Math.max(0, requested - 1));
    const out: string[] = [];
    await walk(target, depth, "", out);
    if (out.length === 0) return "(empty directory)";
    return target + "\n" + out.join("\n");
  },
};

export default list;
