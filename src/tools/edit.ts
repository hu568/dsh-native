/** Replaces text in a file: once by default, everywhere with replace_all. */

import fs from "fs/promises";
import { optBoolean, reqString, reqText, resolvePath } from "./types";
import type { Tool, ToolContext } from "./types";

/** Counts non-overlapping occurrences of `needle` in `haystack`. */
function count(haystack: string, needle: string): number {
  let total = 0;
  let index = haystack.indexOf(needle);
  while (index >= 0) {
    total += 1;
    index = haystack.indexOf(needle, index + needle.length);
  }
  return total;
}

export const edit: Tool = {
  name: "edit",
  description:
    "Replaces an exact piece of a file. old_string must match once unless replace_all is true; read the file first and include enough context to be unique.",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "The file to edit, relative to the workspace." },
      old_string: { type: "string", description: "The exact text to replace." },
      new_string: { type: "string", description: "The replacement text." },
      replace_all: { type: "boolean", description: "Replace every occurrence instead of requiring exactly one." },
    },
    required: ["path", "old_string", "new_string"],
    additionalProperties: false,
  },
  async run(args: Record<string, unknown>, ctx: ToolContext): Promise<string> {
    const target = resolvePath(ctx, reqString(args, "path"));
    const oldString = reqText(args, "old_string");
    const newString = reqText(args, "new_string");
    const replaceAll = optBoolean(args, "replace_all", false);
    if (oldString.length === 0) throw new Error("old_string is empty");
    if (oldString === newString) throw new Error("old_string and new_string are identical");
    const text = await fs.readFile(target, { encoding: "utf8" });
    const found = count(text, oldString);
    if (found === 0) throw new Error("old_string not found in " + target);
    if (found > 1 && !replaceAll) {
      throw new Error("old_string appears " + found + " times in " + target + "; make it unique or set replace_all");
    }
    const next = replaceAll ? text.split(oldString).join(newString) : text.replace(oldString, newString);
    await fs.writeFile(target, next);
    const replaced = replaceAll ? found : 1;
    return "replaced " + replaced + (replaced === 1 ? " occurrence" : " occurrences") + " in " + target;
  },
};

export default edit;
