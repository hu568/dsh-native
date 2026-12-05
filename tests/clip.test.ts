import { describe, expect, test } from "nsh/test";
import { config } from "../src/config";
import { createMemoryFs } from "../src/fs";
import { grep } from "../src/tools/grep";
import { read } from "../src/tools/read";

const cwd = "/work";

describe("tool output clipping", () => {
  test("read clips an overlong line after numbering it", async () => {
    const path = "/work/long.txt";
    const fs = createMemoryFs({ [path]: "x".repeat(50000) });
    const text = await read.run({ path }, { cwd, fs });
    expect(text).toContain(" [truncated]");
    expect(text.length).toBeLessThan(config.maxLineLength + 32);
    expect(text.startsWith("    1| ")).toBe(true);
  });

  test("grep clips every overlong matching line", async () => {
    const dir = "/work/clip";
    const fs = createMemoryFs({ [dir + "/long.txt"]: "needle" + "y".repeat(50000) });
    const text = await grep.run({ pattern: "needle", path: dir }, { cwd, fs });
    expect(text).toContain(" [truncated]");
    for (const line of text.split("\n")) {
      expect(line.length).toBeLessThan(config.maxLineLength + 32);
    }
  });
});
