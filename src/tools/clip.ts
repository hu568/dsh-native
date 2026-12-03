/**
 * Output clipping shared by the tools: pi's truncate.ts, cut down to what this
 * repo needs. Two independent limits, whichever is hit first wins: lines and
 * bytes (2000 lines / 50KB by pi's defaults). A line over the byte budget is
 * marked with the repo-wide ` [truncated]` suffix instead of being spliced.
 *
 * Nothing here is configurable from the environment: the constants below are
 * the tool contract, the same way pi's are.
 */

/** pi's DEFAULT_MAX_LINES: how many lines a head/tail clip keeps. */
export const MAX_LINES = 2000;

/** pi's DEFAULT_MAX_BYTES: how many bytes a head/tail clip keeps. */
export const MAX_BYTES = 50 * 1024;

/** pi's GREP_MAX_LINE_LENGTH: where a single match line is cut. */
export const MAX_LINE_LENGTH = 500;

/** How a clip ended: `null` means nothing was cut. */
export type CutBy = "lines" | "bytes" | null;

/** What one clip() call kept, and what it dropped. */
export interface ClipResult {
  /** The kept text, without any notice. */
  text: string;
  /** Whether anything was cut. */
  truncated: boolean;
  /** Which limit ended the clip. */
  cutBy: CutBy;
  /** Lines in the input. */
  totalLines: number;
  /** Bytes in the input. */
  totalBytes: number;
  /** Lines in `text`. */
  keptLines: number;
  /** Bytes in `text`. */
  keptBytes: number;
  /** Whether the last kept line is a cut-short line (tail clips only). */
  lastLinePartial: boolean;
  /** Whether the first line alone was past the byte budget (head clips only). */
  firstLineOverBudget: boolean;
}

export interface ClipOptions {
  /** How many lines at most; defaults to MAX_LINES. */
  maxLines?: number;
  /** How many bytes at most; defaults to MAX_BYTES. */
  maxBytes?: number;
}

/** UTF-8 byte length, which is what the limits count. */
export function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** `1234B` / `12.3KB` / `1.2MB`, as pi's formatSize. */
export function formatSize(bytes: number): string {
  if (bytes < 1024) return bytes + "B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + "KB";
  return (bytes / (1024 * 1024)).toFixed(1) + "MB";
}

/** Splits the way the limits count lines: no phantom trailing empty line. */
function splitLines(text: string): string[] {
  if (text.length === 0) return [];
  const lines = text.split("\n");
  if (text.endsWith("\n")) lines.pop();
  return lines;
}

/** The empty result of a clip whose first line alone is past the byte budget. */
function nothing(totalBytes: number, totalLines: number): ClipResult {
  return {
    text: "",
    truncated: true,
    cutBy: "bytes",
    totalLines,
    totalBytes,
    keptLines: 0,
    keptBytes: 0,
    lastLinePartial: false,
    firstLineOverBudget: true,
  };
}

/** Keeps the head: the first lines that fit, with a `… [truncated]` line when cut. */
export function clipHead(text: string, options: ClipOptions = {}): ClipResult {
  const maxLines = options.maxLines ?? MAX_LINES;
  const maxBytes = options.maxBytes ?? MAX_BYTES;
  const totalBytes = byteLength(text);
  const lines = splitLines(text);
  const totalLines = lines.length;
  if (totalLines <= maxLines && totalBytes <= maxBytes) {
    return {
      text,
      truncated: false,
      cutBy: null,
      totalLines,
      totalBytes,
      keptLines: totalLines,
      keptBytes: totalBytes,
      lastLinePartial: false,
      firstLineOverBudget: false,
    };
  }
  if (byteLength(lines[0]) > maxBytes) return nothing(totalBytes, totalLines);
  const kept: string[] = [];
  let bytes = 0;
  let cutBy: Exclude<CutBy, null> = "lines";
  for (let i = 0; i < lines.length && i < maxLines; i += 1) {
    const size = byteLength(lines[i]) + (i > 0 ? 1 : 0);
    if (bytes + size > maxBytes) {
      cutBy = "bytes";
      break;
    }
    kept.push(lines[i]);
    bytes += size;
  }
  if (kept.length >= maxLines && bytes <= maxBytes) cutBy = "lines";
  const output = kept.join("\n");
  return {
    text: output,
    truncated: true,
    cutBy,
    totalLines,
    totalBytes,
    keptLines: kept.length,
    keptBytes: byteLength(output),
    lastLinePartial: false,
    firstLineOverBudget: false,
  };
}

/** Cuts `text` down to its last `maxBytes` UTF-8 bytes, on a character boundary. */
function tailBytes(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  const units = Array.from(text);
  let kept: string[] = [];
  let bytes = 0;
  for (let i = units.length - 1; i >= 0 && bytes < maxBytes; i -= 1) {
    const size = byteLength(units[i]);
    if (bytes + size > maxBytes) break;
    kept.unshift(units[i]);
    bytes += size;
  }
  return kept.join("");
}

/** Keeps the tail: the last lines that fit, with a `[truncated] …` line when cut. */
export function clipTail(text: string, options: ClipOptions = {}): ClipResult {
  const maxLines = options.maxLines ?? MAX_LINES;
  const maxBytes = options.maxBytes ?? MAX_BYTES;
  const totalBytes = byteLength(text);
  const lines = splitLines(text);
  const totalLines = lines.length;
  if (totalLines <= maxLines && totalBytes <= maxBytes) {
    return {
      text,
      truncated: false,
      cutBy: null,
      totalLines,
      totalBytes,
      keptLines: totalLines,
      keptBytes: totalBytes,
      lastLinePartial: false,
      firstLineOverBudget: false,
    };
  }
  const kept: string[] = [];
  let bytes = 0;
  let cutBy: Exclude<CutBy, null> = "lines";
  let lastLinePartial = false;
  for (let i = lines.length - 1; i >= 0 && kept.length < maxLines; i -= 1) {
    const size = byteLength(lines[i]) + (kept.length > 0 ? 1 : 0);
    if (bytes + size > maxBytes) {
      cutBy = "bytes";
      // The last line is the interesting one: keep what fits of its end
      // rather than dropping it and showing blank lines above it.
      const room = maxBytes - bytes - (kept.length > 0 ? 1 : 0);
      if (room > 0 && (kept.length === 0 || kept.every((line) => line.trim().length === 0))) {
        const piece = tailBytes(lines[i], room);
        if (piece.length > 0) {
          kept.unshift(piece);
          lastLinePartial = true;
        }
      }
      break;
    }
    kept.unshift(lines[i]);
    bytes += size;
  }
  if (kept.length >= maxLines && bytes <= maxBytes) cutBy = "lines";
  const output = kept.join("\n");
  return {
    text: output,
    truncated: true,
    cutBy,
    totalLines,
    totalBytes,
    keptLines: kept.length,
    keptBytes: byteLength(output),
    lastLinePartial,
    firstLineOverBudget: false,
  };
}

/**
 * Cuts one line to `maxChars` characters, marking the cut with
 * ` [truncated]` (the repo-wide marker). A surrogate pair is never split.
 */
export function clipLine(line: string, maxChars: number = MAX_LINE_LENGTH): string {
  if (maxChars <= 0 || line.length <= maxChars) return line;
  const end = line.charCodeAt(maxChars - 1);
  const next = line.charCodeAt(maxChars);
  const safe = end >= 0xd800 && end <= 0xdbff && next >= 0xdc00 && next <= 0xdfff ? maxChars - 1 : maxChars;
  return line.slice(0, safe) + " [truncated]";
}

/** `[Showing lines 12-34 of 100. Use offset=35 to continue.]`, pi's read footer. */
export function headNotice(result: ClipResult, firstLine: number): string {
  if (!result.truncated) return "";
  const last = firstLine + result.keptLines - 1;
  const next = last + 1;
  if (result.firstLineOverBudget) {
    return (
      "[Line " +
      firstLine +
      " is " +
      formatSize(result.totalBytes) +
      ", over the " +
      formatSize(MAX_BYTES) +
      " limit. Use bash: sed -n '" +
      firstLine +
      "p' FILE | head -c " +
      MAX_BYTES +
      "]"
    );
  }
  const byLimit = result.cutBy === "bytes" ? " (" + formatSize(MAX_BYTES) + " limit)" : "";
  return (
    "[Showing lines " + firstLine + "-" + last + " of " + result.totalLines + byLimit + ". Use offset=" + next + " to continue.]"
  );
}

/** `[truncated: showing the last N of M lines]`, for tail clips. */
export function tailNotice(result: ClipResult): string {
  if (!result.truncated) return "";
  if (result.lastLinePartial) {
    return "[truncated: showing the last " + formatSize(result.keptBytes) + " of the output]";
  }
  return "[truncated: showing the last " + result.keptLines + " of " + result.totalLines + " lines]";
}
