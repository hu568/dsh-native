import { describe, expect, test } from "nsh/test";
import { bash } from "../src/tools/bash";
import { read } from "../src/tools/read";
import type { Exec } from "../src/tools/types";

const cwd = ".";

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

describe("read tool", () => {
  test("numbers lines and honours offset and limit", async () => {
    const text = await read.run({ path: "tests/loop.test.ts", offset: 1, limit: 3 }, { cwd });
    const lines = text.split("\n");
    expect(lines[0]).toContain("1|");
    expect(lines.length).toBeGreaterThanOrEqual(3);
  });

  test("reports a missing file as an error", async () => {
    await expect(read.run({ path: "nope/missing.txt" }, { cwd })).rejects.toThrow();
  });
});
