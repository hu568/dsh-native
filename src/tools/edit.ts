/** Replaces text in a file: one exact piece, or several non-overlapping pieces at once. */

import fs from "fs/promises";
import { optBoolean, reqText, reqString, resolvePath } from "./types";
import type { Tool, ToolContext } from "./types";

/** What to pass when neither shape has content. */
const NEEDS_INPUT = "edit needs either old_string/new_string or a non-empty edits array";

/** One piece to replace: the exact text to find and what replaces it. */
interface Replacement {
  oldString: string;
  newString: string;
}

/** A replacement matched in the original text. */
interface Placed extends Replacement {
  index: number;
  /** 1-based position in the edits array, for messages. */
  order: number;
}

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

/** The start of every occurrence of `needle`, overlapping ones included. */
function starts(haystack: string, needle: string): number[] {
  const found: number[] = [];
  let index = haystack.indexOf(needle);
  while (index >= 0) {
    found.push(index);
    index = haystack.indexOf(needle, index + 1);
  }
  return found;
}

/** A short, quoted head of `text` for error messages. */
function preview(text: string): string {
  return JSON.stringify(text.length > 40 ? text.slice(0, 40) + "..." : text);
}

/** Reads one `edits` entry, accepting the camelCase aliases too. */
function replacementOf(value: unknown, order: number): Replacement {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("edits[" + order + "] must be an object with old_string and new_string");
  }
  const entry = value as Record<string, unknown>;
  const oldString = typeof entry.old_string === "string" ? entry.old_string : entry.oldText;
  const newString = typeof entry.new_string === "string" ? entry.new_string : entry.newText;
  if (typeof oldString !== "string" || typeof newString !== "string") {
    throw new Error("edits[" + order + "] needs both old_string and new_string");
  }
  return { oldString, newString };
}

/** Matches every replacement in the original text, rejecting empties, repeats and overlaps. */
function placeAll(edits: Replacement[], text: string, target: string): Placed[] {
  const placed: Placed[] = [];
  edits.forEach((replacement, i) => {
    const order = i + 1;
    const { oldString } = replacement;
    if (oldString.length === 0) throw new Error("edit " + order + " has an empty old_string");
    const found = starts(text, oldString);
    if (found.length === 0) {
      throw new Error("edit " + order + ": old_string not found in " + target + ": " + preview(oldString));
    }
    if (found.length > 1) {
      throw new Error(
        "edit " + order + ": old_string appears " + found.length + " times in " + target + "; add more context to make it unique: " + preview(oldString),
      );
    }
    placed.push({ ...replacement, index: found[0], order });
  });
  const ordered = [...placed].sort((a, b) => a.index - b.index);
  for (let i = 1; i < ordered.length; i += 1) {
    const before = ordered[i - 1];
    const after = ordered[i];
    if (after.index < before.index + before.oldString.length) {
      throw new Error("edit " + before.order + " and edit " + after.order + " overlap in " + target);
    }
  }
  return ordered;
}

/** Splices every placed replacement into the original text in one pass. */
function splice(text: string, placed: Placed[]): string {
  let next = "";
  let cursor = 0;
  for (const item of placed) {
    next += text.slice(cursor, item.index) + item.newString;
    cursor = item.index + item.oldString.length;
  }
  return next + text.slice(cursor);
}

export const edit: Tool = {
  name: "edit",
  description:
    "Replaces exact text in a file. Pass old_string once (or everywhere with replace_all), or an edits array of { old_string, new_string } pairs applied to the original text at once; every old_string must match exactly once and the matches must not overlap. Read the file first and include enough context to be unique.",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "The file to edit, relative to the workspace." },
      old_string: { type: "string", description: "The exact text to replace; matches once unless replace_all is true." },
      new_string: { type: "string", description: "The replacement text for old_string." },
      replace_all: { type: "boolean", description: "Replace every occurrence of old_string instead of requiring exactly one." },
      edits: {
        type: "array",
        description: "Several exact replacements, each matched once against the original file and applied together.",
        items: {
          type: "object",
          properties: {
            old_string: { type: "string", description: "The exact text to replace; must match once in the original file." },
            new_string: { type: "string", description: "The replacement text." },
          },
          required: ["old_string", "new_string"],
          additionalProperties: false,
        },
      },
    },
    required: ["path"],
    additionalProperties: false,
  },
  async run(args: Record<string, unknown>, ctx: ToolContext): Promise<string> {
    const target = resolvePath(ctx, reqString(args, "path"));
    const editsArg = args.edits;
    const hasEdits = editsArg !== undefined && editsArg !== null;
    const legacyOld = typeof args.old_string === "string" ? args.old_string : "";
    const legacyNew = typeof args.new_string === "string" ? args.new_string : "";
    const replaceAll = optBoolean(args, "replace_all", false);

    if (hasEdits) {
      if (legacyOld.length > 0 || legacyNew.length > 0) {
        throw new Error("pass either old_string/new_string or edits, not both: " + target);
      }
      if (replaceAll) throw new Error("replace_all applies to old_string, not edits: " + target);
      if (!Array.isArray(editsArg)) throw new Error("edits must be an array of { old_string, new_string } in " + target);
      if (editsArg.length === 0) throw new Error(NEEDS_INPUT);
      const replacements = editsArg.map((value, i) => replacementOf(value, i + 1));
      const text = await fs.readFile(target, { encoding: "utf8" });
      const placed = placeAll(replacements, text, target);
      await fs.writeFile(target, splice(text, placed));
      const total = placed.length;
      return "replaced " + total + (total === 1 ? " edit" : " edits") + " in " + target;
    }

    if (typeof args.old_string !== "string" && typeof args.new_string !== "string") throw new Error(NEEDS_INPUT);
    const oldString = reqText(args, "old_string");
    const newString = reqText(args, "new_string");
    if (oldString.length === 0) throw new Error("old_string is empty");
    if (oldString === newString) throw new Error("old_string and new_string are identical");
    const text = await fs.readFile(target, { encoding: "utf8" });
    const found = count(text, oldString);
    if (found === 0) throw new Error("old_string not found in " + target);
    if (found > 1 && !replaceAll) {
      throw new Error("old_string appears " + found + " times in " + target + "; make it unique or set replace_all");
    }
    // Spliced by hand: String.replace() would read `$&` and friends in new_string
    // as replacement patterns and mangle the text the model asked for.
    const index = text.indexOf(oldString);
    const next = replaceAll ? text.split(oldString).join(newString) : text.slice(0, index) + newString + text.slice(index + oldString.length);
    await fs.writeFile(target, next);
    const replaced = replaceAll ? found : 1;
    return "replaced " + replaced + (replaced === 1 ? " occurrence" : " occurrences") + " in " + target;
  },
};

export default edit;
