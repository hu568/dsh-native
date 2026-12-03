import { describe, expect, test } from "nsh/test";
import fs from "fs/promises";
import { join } from "path";
import { config } from "../src/config";
import { appRoot } from "../src/paths";
import { grep } from "../src/tools/grep";
import { read } from "../src/tools/read";

const cwd = appRoot();

describe("tool output clipping", () => {
  test("read clips an overlong line after numbering it", async () => {
    const dir = join(cwd, ".nsh-clip-read-" + Date.now() + "-" + Math.random().toString(16).slice(2));
    const path = join(dir, "long.txt");
    await fs.mkdir(dir, { recursive: true });
    try {
      await fs.writeFile(path, "x".repeat(50000));
      const text = await read.run({ path }, { cwd });
      expect(text).toContain(" [truncated]");
      expect(text.length).toBeLessThan(config.maxLineLength + 32);
      expect(text.startsWith("    1| ")).toBe(true);
    } finally {
      if (await fs.exists(path)) await fs.unlink(path);
      await fs.rmdir(dir);
    }
  });

  test("grep clips every overlong matching line", async () => {
    const dir = join(cwd, ".nsh-clip-grep-" + Date.now() + "-" + Math.random().toString(16).slice(2));
    const path = join(dir, "long.txt");
    await fs.mkdir(dir, { recursive: true });
    try {
      await fs.writeFile(path, "needle" + "y".repeat(50000));
      const text = await grep.run({ pattern: "needle", path: dir }, { cwd });
      expect(text).toContain(" [truncated]");
      for (const line of text.split("\n")) {
        expect(line.length).toBeLessThan(config.maxLineLength + 32);
      }
    } finally {
      if (await fs.exists(path)) await fs.unlink(path);
      await fs.rmdir(dir);
    }
  });
});
