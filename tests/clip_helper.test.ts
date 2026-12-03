import { describe, expect, test } from "nsh/test";
import {
  clipHead,
  clipLine,
  clipTail,
  formatSize,
  headNotice,
  MAX_BYTES,
  MAX_LINES,
  tailNotice,
} from "../src/tools/clip";

/** `count` numbered lines: `line 1` … `line count`. */
function lines(count: number, width = 0): string {
  const out: string[] = [];
  for (let i = 1; i <= count; i += 1) out.push("line " + i + " " + "x".repeat(width));
  return out.join("\n");
}

describe("clipHead", () => {
  test("leaves text under both limits alone", () => {
    const result = clipHead("a\nb\n");
    expect(result.truncated).toBe(false);
    expect(result.cutBy).toBe(null);
    expect(result.text).toBe("a\nb\n");
    expect(result.totalLines).toBe(2);
  });

  test("keeps the first lines up to the line limit", () => {
    const result = clipHead(lines(MAX_LINES + 10));
    expect(result.truncated).toBe(true);
    expect(result.cutBy).toBe("lines");
    expect(result.keptLines).toBe(MAX_LINES);
    expect(result.totalLines).toBe(MAX_LINES + 10);
    expect(result.text.startsWith("line 1 ")).toBe(true);
    expect(result.text.endsWith("line " + MAX_LINES + " ")).toBe(true);
  });

  test("the byte limit wins when it comes first", () => {
    const result = clipHead(lines(10, 1000), { maxBytes: 2000, maxLines: 2000 });
    expect(result.truncated).toBe(true);
    expect(result.cutBy).toBe("bytes");
    expect(result.keptBytes).toBeLessThanOrEqual(2000);
    // A whole line is always kept: never a partial one.
    for (const line of result.text.split("\n")) expect(line.startsWith("line ")).toBe(true);
  });

  test("a first line past the byte budget is reported, not shown", () => {
    const result = clipHead("y".repeat(100), { maxBytes: 10 });
    expect(result.firstLineOverBudget).toBe(true);
    expect(result.text).toBe("");
    expect(result.truncated).toBe(true);
  });
});

describe("clipTail", () => {
  test("keeps the last lines up to the line limit", () => {
    const result = clipTail(lines(MAX_LINES + 5));
    expect(result.truncated).toBe(true);
    expect(result.cutBy).toBe("lines");
    expect(result.keptLines).toBe(MAX_LINES);
    expect(result.text.startsWith("line 6 ")).toBe(true);
  });

  test("keeps the end of a last line that alone blows the budget", () => {
    const text = "small\n" + "z".repeat(5000);
    const result = clipTail(text, { maxBytes: 100, maxLines: 100 });
    expect(result.truncated).toBe(true);
    expect(result.lastLinePartial).toBe(true);
    expect(result.keptBytes).toBeLessThanOrEqual(100);
    expect(result.text.endsWith("z")).toBe(true);
  });

  test("counts bytes, not UTF-16 units", () => {
    const result = clipTail("é".repeat(100), { maxBytes: 20 });
    expect(result.keptBytes).toBeLessThanOrEqual(20);
    expect(result.text.endsWith("é")).toBe(true);
  });

  test("leaves text under both limits alone", () => {
    expect(clipTail("a\nb").text).toBe("a\nb");
    expect(clipTail("a\nb").truncated).toBe(false);
  });
});

describe("clipLine", () => {
  test("marks a cut line with the repo-wide marker", () => {
    const cut = clipLine("x".repeat(600), 500);
    expect(cut.length).toBe(500 + " [truncated]".length);
    expect(cut.endsWith(" [truncated]")).toBe(true);
    expect(clipLine("short", 500)).toBe("short");
  });

  test("never splits a surrogate pair", () => {
    const cut = clipLine("a" + "😀".repeat(10), 4);
    // A cut at 4 units would keep half an emoji; it backs off to 3.
    expect(cut.slice(0, -" [truncated]".length)).toBe("a😀");
  });

  test("a zero or negative width means no clipping", () => {
    expect(clipLine("x".repeat(10), 0)).toBe("x".repeat(10));
  });
});

describe("notices", () => {
  test("formatSize says B, KB and MB", () => {
    expect(formatSize(12)).toBe("12B");
    expect(formatSize(MAX_BYTES)).toBe("50.0KB");
    expect(formatSize(2 * 1024 * 1024)).toBe("2.0MB");
  });

  test("a head notice says where to continue", () => {
    const result = clipHead(lines(MAX_LINES + 10));
    const notice = headNotice(result, 1);
    expect(notice).toContain("Showing lines 1-" + MAX_LINES + " of " + (MAX_LINES + 10));
    expect(notice).toContain("Use offset=" + (MAX_LINES + 1) + " to continue");
  });

  test("a tail notice says how much of the output survived", () => {
    const result = clipTail(lines(MAX_LINES + 5));
    expect(tailNotice(result)).toContain("showing the last " + MAX_LINES + " of " + (MAX_LINES + 5) + " lines");
    expect(tailNotice(clipTail("short"))).toBe("");
  });
});
