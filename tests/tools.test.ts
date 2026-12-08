import { describe, expect, test } from "nsh/test";
import { resolve } from "path";
import { cleanPath, createMemoryFs, realFs } from "../src/fs";
import { bash } from "../src/tools/bash";
import { glob } from "../src/tools/glob";
import { grep } from "../src/tools/grep";
import { read } from "../src/tools/read";
import { write } from "../src/tools/write";
import { fsOf } from "../src/tools/types";
import type { Exec } from "../src/tools/types";

const cwd = ".";

/**
 * A path the tools and the memory fs agree on: resolved to an absolute path, then
 * written the way the file system normalizes it (see `cleanPath`) — absolute on
 * every platform, "/" between segments. The memory tree and the tool arguments
 * both go through `at`, so they cannot drift apart on a platform's own spelling.
 */
const at = (base: string, ...parts: string[]): string => cleanPath(resolve(base, ...parts));

/** Where the memory-tree cases keep their files; absolute on every platform. */
const WORK = at("/work");

/** A stand-in for the real runner. */
function fakeExec(result: { stdout?: string; stderr?: string; code?: number | null }): Exec {
  return async () => ({
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    code: result.code === undefined ? 0 : result.code,
  });
}

describe("bash tool", () => {
  test("reports the exit code and output", async () => {
    const text = await bash.run({ command: "ls" }, { cwd, exec: fakeExec({ stdout: "a\nb\n", code: 0 }) });
    expect(text).toBe("exit code: 0\na\nb\n");
  });

  test("keeps stderr, and says so when nothing printed", async () => {
    const noisy = await bash.run({ command: "x" }, { cwd, exec: fakeExec({ stderr: "boom", code: 2 }) });
    expect(noisy).toBe("exit code: 2\nboom");
    const silent = await bash.run({ command: "true" }, { cwd, exec: fakeExec({}) });
    expect(silent).toBe("exit code: 0\n(no output)");
  });

  test("requires a command", async () => {
    await expect(bash.run({}, { cwd, exec: fakeExec({}) })).rejects.toThrow("missing argument: command");
  });
});

describe("tool context", () => {
  test("falls back to the real fs when nothing is injected", () => {
    expect(fsOf({ cwd })).toBe(realFs);
  });

  test("uses the injected fs when there is one", () => {
    const injected = createMemoryFs();
    expect(fsOf({ cwd, fs: injected })).toBe(injected);
  });
});

describe("read tool", () => {
  test("numbers lines and honours offset and limit", async () => {
    const fs = createMemoryFs({ [at(WORK, "lines.txt")]: "one\ntwo\nthree\nfour\n" });
    const text = await read.run({ path: at(WORK, "lines.txt"), offset: 2, limit: 2 }, { cwd: WORK, fs });
    const lines = text.split("\n");
    expect(lines[0]).toBe("    2| two");
    expect(lines[1]).toBe("    3| three");
    expect(lines[2]).toBe("[truncated: showing lines 2-3 of 4]");
  });

  test("reads a paged window of a long file", async () => {
    const body = Array.from({ length: 40 }, (_unused, i) => "line " + (i + 1)).join("\n");
    const fs = createMemoryFs({ "/work/long.txt": body });
    const text = await read.run({ path: "/work/long.txt", limit: 3 }, { cwd: "/work", fs });
    expect(text.split("\n")).toEqual(["    1| line 1", "    2| line 2", "    3| line 3", "[truncated: showing lines 1-3 of 40]"]);
  });

  test("an empty file says so", async () => {
    const fs = createMemoryFs({ [at(WORK, "empty.txt")]: "" });
    expect(await read.run({ path: at(WORK, "empty.txt") }, { cwd: WORK, fs })).toBe("(empty file)");
  });

  test("reports a missing file as an error", async () => {
    const fs = createMemoryFs();
    await expect(read.run({ path: "nope/missing.txt" }, { cwd: "/work", fs })).rejects.toThrow();
  });

  // The regression guard: without an injected fs the tool still reads the real one.
  test("reads a real file when nothing is injected", async () => {
    const text = await read.run({ path: "tests/fs.test.ts", limit: 1 }, { cwd: "." });
    expect(text.startsWith("    1| ")).toBe(true);
    expect(text).toContain("nsh/test");
  });
});

describe("write tool", () => {
  test("creates missing directories, then writes the whole file", async () => {
    const fs = createMemoryFs({ [at(WORK, "keep.txt")]: "x" });
    const target = at(WORK, "deep/new/file.txt");
    const text = await write.run({ path: target, content: "hello" }, { cwd: WORK, fs });
    expect(text).toBe("wrote 5 bytes to " + target);
    expect(await fs.readFile(target, "utf8")).toBe("hello");
  });
});

describe("grep tool", () => {
  test("walks a memory tree, reporting path:line:text", async () => {
    const fs = createMemoryFs({
      "/work/src/a.ts": "const one = 1;\nconst needle = 2;\n",
      "/work/src/deep/b.ts": "needle again\n",
      "/work/src/skip.txt": "needle but wrong suffix\n",
    });
    const text = await grep.run({ pattern: "needle", path: "/work", include: ".ts" }, { cwd: "/work", fs });
    const lines = text.split("\n").sort();
    expect(lines).toEqual(["src/a.ts:2:const needle = 2;", "src/deep/b.ts:1:needle again"]);
  });
});

describe("glob tool", () => {
  test("finds files under a memory tree, sorted", async () => {
    const fs = createMemoryFs({
      "/work/src/a.ts": "x",
      "/work/src/deep/b.ts": "x",
      "/work/src/deep/c.md": "x",
    });
    const text = await glob.run({ pattern: "src/**/*.ts", dir: "/work" }, { cwd: "/work", fs });
    expect(text.split("\n")).toEqual(["src/a.ts", "src/deep/b.ts"]);
  });
});
