/**
 * The command runner: which shell a host grants, how a killed child is reported
 * and how a missing shell is explained.
 *
 * Nothing here starts a real process: the cases drive the pure pieces — the
 * candidate list, the exit-report reader and the cwd normalizer — with the exact
 * shapes measured on nsh 0.8.1.
 */

import { describe, expect, test } from "nsh/test";
import { isAbsolute } from "path";
import { absoluteCwd, noShellError, outcomeOf, shellCandidates, unusableShell } from "../src/tools/exec";

describe("the shells a host may run", () => {
  test("Windows prefers a Git bash it can prove is installed", () => {
    const env = {
      ProgramFiles: "C:\\Program Files",
      LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local",
    };
    const found = shellCandidates("win32", env);
    // Measured on Windows: a bare "bash" resolves through PATH to WSL, which
    // answers with /mnt/... paths the file tools cannot use, and took 6.5 s to
    // start; Git for Windows' bash maps /c/... back to the drives and started in
    // 0.6 s. So the proven install wins and WSL is only the fallback.
    // Which separator path.join uses is the platform's business, so the
    // assertion is about the order and the install location, not the spelling.
    expect(found).toHaveLength(3);
    expect(found[0].executable).toMatch(/^C:\\Program Files[\\/]Git[\\/]bin[\\/]bash\.exe$/);
    expect(found[1].executable).toMatch(/^C:\\Users\\me\\AppData\\Local[\\/]Programs[\\/]Git[\\/]bin[\\/]bash\.exe$/);
    expect(found[2].executable).toBe("bash");
    expect(found[0].note).toContain("Git for Windows");
  });

  test("a Windows host with no Program Files falls back to PATH's bash", () => {
    expect(shellCandidates("windows", {}).map((candidate) => candidate.executable)).toEqual(["bash"]);
  });

  test("POSIX keeps bash first, and adds the POSIX shell as the last resort", () => {
    expect(shellCandidates("linux", {}).map((candidate) => candidate.executable)).toEqual(["/bin/bash", "bash", "sh"]);
  });

  test("DSH_SHELL is tried first, and never twice", () => {
    const found = shellCandidates("win32", { ProgramFiles: "C:\\Program Files", DSH_SHELL: "bash" });
    expect(found[0].executable).toBe("bash");
    expect(found.filter((candidate) => candidate.executable === "bash")).toHaveLength(1);
    expect(found[0].note).toContain("DSH_SHELL");
  });

  test("an empty DSH_SHELL grants nothing extra", () => {
    expect(shellCandidates("linux", { DSH_SHELL: "   " }).map((candidate) => candidate.executable)).toEqual([
      "/bin/bash",
      "bash",
      "sh",
    ]);
  });

  test("the harness's numeric marker is not mistaken for a shell", () => {
    // DeepSeek Harness exports DSH_SHELL=1 into every shell it starts. The app
    // reads the same name for its override, so the marker must not become an
    // executable: on this host that would be a doomed spawn before every command.
    expect(shellCandidates("linux", { DSH_SHELL: "1" }).map((candidate) => candidate.executable)).toEqual([
      "/bin/bash",
      "bash",
      "sh",
    ]);
  });
});

describe("what a spawn failure means", () => {
  test("not granted, and not installed, are both unusable", () => {
    expect(unusableShell({ code: "ERR_ACCESS_DENIED" })).toBe(true);
    expect(unusableShell({ code: "ENOENT" })).toBe(true);
    expect(unusableShell({ code: "EACCES" })).toBe(true);
    // Measured: the desktop runtime reports a granted-but-missing executable
    // with no code at all, only its own wording.
    expect(unusableShell(new Error("executable `pwsh` was not found in the host PATH"))).toBe(true);
    expect(unusableShell(new Error("`definitely-not-a-shell` is not granted by capabilities.process.execute"))).toBe(true);
  });

  test("a real failure is not mistaken for an unusable shell", () => {
    expect(unusableShell(new Error("filesystem paths must be absolute"))).toBe(false);
    expect(unusableShell({ code: "ETIMEDOUT" })).toBe(false);
    expect(unusableShell("boom")).toBe(false);
  });

  test("no shell at all points the reader at nsh.json", () => {
    // The person reading this error is the one who has to grant a shell, so the
    // message names the file and the key, not only the shells that were tried.
    const error = noShellError(["bash (PATH's bash): `bash` is not granted by capabilities.process.execute"]);
    expect(error.message).toContain("nsh.json");
    expect(error.message).toContain("capabilities.process.execute");
    expect(error.message).toContain("DSH_SHELL");
    expect(error.message).toContain("bash");
  });

  test("no shell at all says nothing was granted rather than listing nothing", () => {
    expect(noShellError([]).message).toContain("nothing was granted");
  });
});

describe("reading the runtime's exit report", () => {
  test("a command that ends by itself reports its own status", () => {
    const outcome = outcomeOf({ code: 3, signal: null }, false);
    expect(outcome.code).toBe(3);
    expect(outcome.timedOut).toBeUndefined();
    expect(outcome.aborted).toBeUndefined();
  });

  test("a child we killed has no status of its own", () => {
    // Measured: our own kill settles as code 1, signal null — identical to a
    // command that returned 1. The only evidence is that the kill was ours, so
    // the status becomes null and the reason is named.
    const outcome = outcomeOf({ code: 1, signal: null }, true);
    expect(outcome.code).toBe(null);
    expect(outcome.aborted).toBe(true);
    expect(outcome.timedOut).toBeUndefined();
  });

  test("the runtime's deadline is a timeout, not an exit code 1", () => {
    const outcome = outcomeOf({ code: 1, signal: null, error: "process timed out", errorCode: "ETIMEDOUT" }, false);
    expect(outcome.code).toBe(null);
    expect(outcome.timedOut).toBe(true);
    // The runtime's own wording stays, so a reader sees why it ended.
    expect(outcome.stderr).toContain("ETIMEDOUT");
    expect(outcome.stderr).toContain("process timed out");
  });

  test("a clean exit stays a clean exit", () => {
    expect(outcomeOf({ code: 0, signal: null }, false).code).toBe(0);
    expect(outcomeOf({ code: null, signal: null }, false).code).toBe(1);
  });
});

describe("the working directory a spawn needs", () => {
  test("an absolute path is passed through untouched", () => {
    const absolute = absoluteCwd(".");
    expect(absoluteCwd(absolute)).toBe(absolute);
  });

  test("the relative cwd the runtime rejects becomes absolute", () => {
    // Measured: process.spawn rejects "." with "filesystem paths must be
    // absolute and contain no parent traversal", so the tool layer's fallback
    // to "." has to be resolved before the spawn.
    expect(isAbsolute(absoluteCwd("."))).toBe(true);
    expect(isAbsolute(absoluteCwd(""))).toBe(true);
    expect(isAbsolute(absoluteCwd("   "))).toBe(true);
    expect(isAbsolute(absoluteCwd("sub/dir"))).toBe(true);
    expect(absoluteCwd(".")).toBe(absoluteCwd(""));
  });
});
