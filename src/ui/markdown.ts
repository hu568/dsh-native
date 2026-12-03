/**
 * Just enough Markdown for an assistant reply: code fences, headings and
 * bullets, one block per line. No inline parsing, no nesting.
 */

export type BlockKind = "text" | "code" | "heading" | "bullet";

/** One line of a reply, with what it is. */
export interface Block {
  kind: BlockKind;
  text: string;
  /** The fence's language, on a code line. */
  lang?: string;
}

const FENCE = /^\s*```\s*([\w.+#-]*)\s*$/;
const HEADING = /^\s*(#{1,6})\s+(.*)$/;
const BULLET = /^\s*(?:[-*+]|\d{1,3}[.)])\s+(.*)$/;

/** Splits a reply into the blocks the view draws, one per line. */
export function parseMarkdown(source: string): Block[] {
  const blocks: Block[] = [];
  let lang: string | undefined;
  for (const line of source.split("\n")) {
    const fence = FENCE.exec(line);
    if (fence !== null) {
      if (lang === undefined) {
        lang = fence[1].length > 0 ? fence[1] : "text";
      } else {
        lang = undefined;
      }
      continue;
    }
    if (lang !== undefined) {
      blocks.push({ kind: "code", text: line, lang });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading !== null) {
      blocks.push({ kind: "heading", text: heading[2].trim() });
      continue;
    }
    const bullet = BULLET.exec(line);
    if (bullet !== null) {
      blocks.push({ kind: "bullet", text: bullet[1] });
      continue;
    }
    blocks.push({ kind: "text", text: line });
  }
  return blocks;
}

/** The first non-empty line, clipped, for a one-line preview. */
export function firstLine(text: string, limit = 80): string {
  const line = text.split("\n").find((part) => part.trim().length > 0) ?? "";
  return line.length > limit ? line.slice(0, limit) + "…" : line;
}

/** The lines of a code block joined back, for copying or a one-line preview. */
export function codeText(blocks: Block[]): string {
  return blocks
    .filter((block) => block.kind === "code")
    .map((block) => block.text)
    .join("\n");
}
