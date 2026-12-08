/**
 * The pwsh tool and its executor, driven by stand-ins: no PowerShell runs here.
 *
 * Two layers are worth pinning separately. The tool renders one result shape
 * (`exit code: N` first, exactly like bash) and turns a launch failure into a
 * throw; the executor decides *which* PowerShell ran and whether a command
 * ended by itself or was stopped, which on Windows cannot be read off the exit
 * status (a force-kill reports code 1 and no signal).
 */

import process from "process";
import { describe, expect, test } from "nsh/test";
import { config } from "../src/config";
import { pwsh } from "../src/tools/pwsh";
import {
  ENCODING_PREAMBLE,
  ENV_OVERRIDES,
  candidatePwshPaths,
  createPwshExec,
  envOf,
  envPreamble,
  pwshArgv,
  pwshCommand,
} from "../src/tools/pwsh-exec";
import type { PwshChild, PwshExit } from "../src/tools/pwsh-exec";
import type { PwshExec, PwshResult } from "../src/tools/types";

const cwd = ".";

/** A result the way the real executor reports one. */
function result(extra: Partial<PwshResult> = {}): PwshResult {
  return { stdout: "", stderr: "", code: 0, timedOut: false, aborted: false, executable: "pwsh", ...extra };
}

/** An injected executor that answers with `answer` and records the call. */
function fakePwsh(answer: PwshResult, seen: { command: string; cwd: string; timeoutMs: number; aborted: boolean }[] = []): PwshExec {
  return async (command, workdir, timeoutMs, signal) => {
    seen.push({ command, cwd: workdir, timeoutMs, aborted: signal?.aborted === true });
    return answer;
  };
}

describe("pwsh tool", () => {
  test("reports the exit code first, then the output", async () => {
    const text = await pwsh.run({ command: "Get-ChildItem" }, { cwd, pwsh: fakePwsh(result({ stdout: "a\nb\n" })) });
    expect(text).toBe("exit code: 0\na\nb\n");
  });

  test("marks a nonzero exit the same way bash does, and keeps stderr apart", async () => {
    const text = await pwsh.run({ command: "x" }, { cwd, pwsh: fakePwsh(result({ stderr: "boom", code: 2 })) });
    expect(text).toBe("exit code: 2\n[stderr]\nboom");
  });

  test("says so when nothing printed", async () => {
    const text = await pwsh.run({ command: "exit" }, { cwd, pwsh: fakePwsh(result()) });
    expect(text).toBe("exit code: 0\n(no output)");
  });

  test("a timed-out command reports signal plus the deadline, not its code", async () => {
    const text = await pwsh.run(
      { command: "Start-Sleep 99" },
      // The runtime reports a deadline as code 1 with no signal: the code alone
      // would read as "the command failed", so the facts we measured win.
      { cwd, pwsh: fakePwsh(result({ code: 1, timedOut: true })) },
    );
    expect(text.split("\n")[0]).toBe("exit code: signal");
    expect(text).toContain("[timed out after " + config.commandTimeoutMs + "ms]");
  });

  test("honours a per-call timeout and workdir", async () => {
    const seen: { command: string; cwd: string; timeoutMs: number; aborted: boolean }[] = [];
    await pwsh.run({ command: "pwd", timeoutMs: 1500, workdir: "sub" }, { cwd: ".", pwsh: fakePwsh(result(), seen) });
    expect(seen[0].timeoutMs).toBe(1500);
    // resolvePath's separator is the host's, so the assertion is on the shape:
    // a relative workdir joins the context's cwd instead of replacing it.
    expect(seen[0].cwd.endsWith("sub")).toBe(true);
    expect(seen[0].cwd.length).toBeGreaterThan("sub".length);
  });

  test("accepts an absolute workdir as it is", async () => {
    const seen: { command: string; cwd: string; timeoutMs: number; aborted: boolean }[] = [];
    // Absolute on whichever host runs the suite, so the assertion is about
    // resolvePath, not about this machine's drive letters.
    const absolute = process.platform === "win32" || process.platform === "windows" ? "C:\\elsewhere" : "/elsewhere";
    await pwsh.run({ command: "pwd", workdir: absolute }, { cwd, pwsh: fakePwsh(result(), seen) });
    expect(seen[0].cwd).toBe(absolute);
  });

  test("defaults the timeout to the configured one", async () => {
    const seen: { command: string; cwd: string; timeoutMs: number; aborted: boolean }[] = [];
    await pwsh.run({ command: "pwd" }, { cwd: "/work", pwsh: fakePwsh(result(), seen) });
    expect(seen[0].timeoutMs).toBe(config.commandTimeoutMs);
  });

  test("requires a command", async () => {
    await expect(pwsh.run({}, { cwd, pwsh: fakePwsh(result()) })).rejects.toThrow("missing argument: command");
    await expect(pwsh.run({ command: "" }, { cwd, pwsh: fakePwsh(result()) })).rejects.toThrow("missing argument: command");
  });

  test("rejects a timeout that is not a positive number", async () => {
    await expect(pwsh.run({ command: "x", timeoutMs: 0 }, { cwd, pwsh: fakePwsh(result()) })).rejects.toThrow(
      "invalid timeoutMs",
    );
    await expect(pwsh.run({ command: "x", timeoutMs: -5 }, { cwd, pwsh: fakePwsh(result()) })).rejects.toThrow(
      "invalid timeoutMs",
    );
  });

  test("passes the caller's abort through to the executor", async () => {
    const seen: { command: string; cwd: string; timeoutMs: number; aborted: boolean }[] = [];
    const controller = new AbortController();
    controller.abort();
    await pwsh.run({ command: "x" }, { cwd, pwsh: fakePwsh(result(), seen), signal: controller.signal });
    expect(seen[0].aborted).toBe(true);
  });

  test("an interrupted command still answers, with the output it had", async () => {
    // bash returns `exit code: signal` when its child is killed; throwing here
    // would make the tool result vanish and the model would lose the output.
    const aborted = fakePwsh(result({ aborted: true, code: 1, stdout: "half done\n" }));
    const text = await pwsh.run({ command: "x" }, { cwd, pwsh: aborted });
    expect(text.split("\n")[0]).toBe("exit code: signal");
    expect(text).toContain("[stopped: interrupted before the command exited]");
    expect(text).toContain("half done");
  });

  test("an exit 1 the command chose is not mistaken for our kill", async () => {
    const text = await pwsh.run({ command: "exit 1" }, { cwd, pwsh: fakePwsh(result({ code: 1 })) });
    expect(text.split("\n")[0]).toBe("exit code: 1");
    expect(text).not.toContain("[stopped:");
    expect(text).not.toContain("[timed out");
  });

  test("a launch failure is thrown, not turned into a result", async () => {
    const failing: PwshExec = async () => {
      throw new Error("no PowerShell this app may run: pwsh.exe: ENOENT");
    };
    await expect(pwsh.run({ command: "x" }, { cwd, pwsh: failing })).rejects.toThrow("no PowerShell this app may run");
  });

  test("is in the app's own registry, where the model can call it", async () => {
    // The registry is the only thing that decides what a turn is offered: a
    // tool implemented but not listed is dead code as far as the model goes.
    const registry = await import("../src/tools/index");
    expect(registry.tools.map((tool) => tool.name)).toContain("pwsh");
    expect(registry.specs().map((spec) => spec.function.name)).toContain("pwsh");
  });

  test("declares itself to the model with the arguments it reads", () => {
    expect(pwsh.name).toBe("pwsh");
    expect(pwsh.parameters.required).toEqual(["command"]);
    expect(pwsh.parameters.additionalProperties).toBe(false);
    expect(Object.keys(pwsh.parameters.properties).sort()).toEqual(["command", "description", "timeoutMs", "workdir"]);
    // The description is the model's only instruction: it has to say what is
    // different about this shell, or the model will keep using bash syntax.
    expect(pwsh.description).toContain("PowerShell");
    expect(pwsh.description).toContain("fresh");
  });
});

describe("pwsh executable resolution", () => {
  const winEnv = {
    ProgramFiles: "C:\\Program Files",
    SystemRoot: "C:\\Windows",
    Path: "C:\\One;C:\\Two",
  };

  test("reads an environment name case-insensitively", () => {
    // nsh hands over "Path", Node's own environ has "PATH", and PowerShell's
    // $env: spelling is any of those: the lookup cannot care.
    expect(envOf({ Path: "a" }, "PATH")).toBe("a");
    expect(envOf({ PATH: "b" }, "path")).toBe("b");
    expect(envOf({}, "PATH")).toBe("");
  });

  test("walks PowerShell 7, then PATH, then Windows PowerShell 5.1, then bare names", () => {
    const candidates = candidatePwshPaths(winEnv, "", "win32");
    expect(candidates[0]).toBe("C:\\Program Files\\PowerShell\\7\\pwsh.exe");
    expect(candidates).toContain("C:\\One\\pwsh.exe");
    expect(candidates).toContain("C:\\Two\\pwsh.exe");
    expect(candidates).toContain(
      "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    );
    // A portable manifest can only grant bare names; the absolute candidates
    // above are then refused and these keep the tool usable through PATH.
    expect(candidates.slice(-2)).toEqual(["pwsh.exe", "powershell.exe"]);
  });

  test("strips the quotes setx leaves around a PATH entry", () => {
    const candidates = candidatePwshPaths({ ProgramFiles: "C:\\Program Files", SystemRoot: "C:\\Windows", Path: '"C:\\Quoted";' }, "", "win32");
    expect(candidates).toContain("C:\\Quoted\\pwsh.exe");
  });

  test("an explicit path replaces the whole search", () => {
    expect(candidatePwshPaths(winEnv, "D:\\bin\\pwsh.exe", "win32")).toEqual(["D:\\bin\\pwsh.exe"]);
  });

  test("elsewhere the bare name is the only candidate", () => {
    expect(candidatePwshPaths(winEnv, "", "linux")).toEqual(["pwsh"]);
    expect(candidatePwshPaths(winEnv, "", "darwin")).toEqual(["pwsh"]);
    // nsh reports Rust's platform name, not Node's.
    expect(candidatePwshPaths(winEnv, "", "windows")[0]).toBe("C:\\Program Files\\PowerShell\\7\\pwsh.exe");
  });

  test("lists each candidate once, even when PATH repeats a directory", () => {
    // nsh concatenates the host's PATH halves, so the same directory shows up
    // several times; without deduping, one "not installed" becomes a dozen retries.
    const once = candidatePwshPaths({ ProgramFiles: "C:\\PF", SystemRoot: "C:\\W", Path: "C:\\A;C:\\A;C:\\B" }, "", "win32");
    expect(once).toHaveLength(6);
    expect(new Set(once).size).toBe(6);
  });

  test("falls back to the conventional roots when the environment is silent", () => {
    const candidates = candidatePwshPaths({}, "", "win32");
    expect(candidates[0]).toBe("C:\\Program Files\\PowerShell\\7\\pwsh.exe");
    expect(candidates).toContain(
      "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    );
    expect(candidates[candidates.length - 1]).toBe("powershell.exe");
  });
});

describe("pwsh command composition", () => {
  test("pins UTF-8 output and the model-facing environment before the command", () => {
    const text = pwshCommand("Get-Item x");
    expect(text.startsWith(ENCODING_PREAMBLE)).toBe(true);
    expect(text).toContain("$env:NO_COLOR='1'; ");
    expect(text).toContain("$env:GIT_PAGER='cat'; ");
    // No TERM=dumb: that is a POSIX convention and pwsh does not read it.
    expect(text).not.toContain("TERM");
    expect(text.endsWith("Get-Item x")).toBe(true);
  });

  test("never stacks a second preamble on text that already has one", () => {
    const once = pwshCommand("x");
    expect(pwshCommand(once)).toBe(once);
  });

  test("quotes a value that carries a single quote", () => {
    expect(envPreamble({ PAGER: "it's" })).toBe("$env:PAGER='it''s'; ");
  });

  test("builds the argv a fresh non-interactive session needs", () => {
    const argv = pwshArgv("C:\\pwsh.exe", "Get-Location");
    expect(argv.slice(0, 5)).toEqual([
      "C:\\pwsh.exe",
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
    ]);
    expect(argv.length).toBe(6);
    expect(argv[5].startsWith(ENCODING_PREAMBLE)).toBe(true);
    expect(argv[5].endsWith("Get-Location")).toBe(true);
  });

  test("the environment it sets is exactly the documented three", () => {
    expect(Object.keys(ENV_OVERRIDES).sort()).toEqual(["GIT_PAGER", "NO_COLOR", "PAGER"]);
  });
});

/**
 * A stand-in for nsh's ChildProcess: it prints its chunks, then reports the
 * exit — or, when the executor killed it, the exit a Windows kill really
 * produces (code 1, no signal), so "we stopped it" is tested against the shape
 * the platform actually gives us instead of a convenient one.
 */
class FakeChild implements PwshChild {
  private readonly onStdout: ((text: string) => void)[] = [];
  private readonly onStderr: ((text: string) => void)[] = [];
  private readonly onExit: ((result: PwshExit) => void)[] = [];
  private killed = false;

  constructor(
    private readonly chunks: { stdout?: string; stderr?: string },
    private readonly exit: PwshExit,
  ) {}

  on(event: "stdout" | "stderr", handler: (text: string) => void): void;
  on(event: "exit", handler: (result: PwshExit) => void): void;
  on(event: "stdout" | "stderr" | "exit", handler: ((text: string) => void) | ((result: PwshExit) => void)): void {
    if (event === "stdout") this.onStdout.push(handler as (text: string) => void);
    else if (event === "stderr") this.onStderr.push(handler as (text: string) => void);
    else this.onExit.push(handler as (result: PwshExit) => void);
  }

  kill(): void {
    this.killed = true;
  }

  /** Emits the streams, then the exit — the order the runtime uses. */
  drive(): void {
    for (const emit of this.onStdout) emit(this.chunks.stdout ?? "");
    for (const emit of this.onStderr) emit(this.chunks.stderr ?? "");
    const exit: PwshExit = this.killed ? { code: 1, signal: null } : this.exit;
    for (const emit of this.onExit) emit(exit);
  }
}

describe("pwsh executor", () => {
  const envOfWin = (): Record<string, string> => ({
    ProgramFiles: "C:\\Program Files",
    SystemRoot: "C:\\Windows",
    Path: "C:\\Store",
  });

  /** A spawner whose candidate \`index\` runs \`answer\`; the ones before it never launch. */
  function spawner(
    tried: string[],
    answer: (executable: string) => FakeChild | never,
  ): (executable: string) => PwshChild {
    return (executable: string) => {
      tried.push(executable);
      const child = answer(executable);
      queueMicrotask(() => child.drive());
      return child;
    };
  }

  test("skips a candidate that never launches and names them all when none does", async () => {
    const tried: string[] = [];
    const exec = createPwshExec((executable: string) => {
      tried.push(executable);
      // The Store alias exists on disk but CreateProcess refuses it.
      throw new Error(executable.includes("Store") ? "os error 1920" : "ENOENT");
    }, envOfWin, "win32");
    await expect(exec("Get-Date", "C:\\work", 1000)).rejects.toThrow("no PowerShell this app may run");
    expect(tried).toContain("C:\\Program Files\\PowerShell\\7\\pwsh.exe");
    expect(tried).toContain("C:\\Store\\pwsh.exe");
    // Absolute 5.1 is tried before the bare names; with a portable manifest
    // only the bare names are granted, and they are the last resort.
    expect(tried).toContain(
      "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    );
    expect(tried[tried.length - 1]).toBe("powershell.exe");
  });

  test("a portable manifest that grants only bare names still finds PowerShell", async () => {
    // Linux cannot accept a list with Windows absolute paths: nsh refuses the
    // whole capability. A manifest both desktops can share therefore grants
    // only bare names, and the executor has to fall through to them.
    const tried: string[] = [];
    const exec = createPwshExec((executable: string) => {
      tried.push(executable);
      if (executable !== "powershell.exe") {
        throw Object.assign(
          new Error("`" + executable + "` is not granted by capabilities.process.execute"),
          { code: "ERR_ACCESS_DENIED" },
        );
      }
      const child = new FakeChild({ stdout: "5.1" }, { code: 0, signal: null });
      queueMicrotask(() => child.drive());
      return child;
    }, envOfWin, "win32");
    const out = await exec("Get-Date", "C:\\work", 1000);
    expect(out.stdout).toBe("5.1");
    expect(out.executable).toBe("powershell.exe");
    expect(tried[tried.length - 1]).toBe("powershell.exe");
  });

  test("the failure names each distinct reason once instead of every path", async () => {
    const exec = createPwshExec(() => {
      throw new Error("ENOENT");
    }, envOfWin, "win32");
    let message = "";
    try {
      await exec("Get-Date", "C:\\work", 1000);
    } catch (err) {
      message = err instanceof Error ? err.message : String(err);
    }
    // Every candidate failed the same way; the reader gets a count, not a wall.
    expect(message).toContain("5 candidate(s) refused");
    expect(message).toContain("ENOENT (5 candidate(s))");
  });

  test("a candidate that dies without printing is a launch failure, not a result", async () => {
    const tried: string[] = [];
    const exec = createPwshExec(
      spawner(tried, (executable) =>
        // A path the runtime can see but not start reports itself this way,
        // with nothing printed before it dies.
        executable.endsWith("powershell.exe")
          ? new FakeChild({ stdout: "5.1" }, { code: 0, signal: null })
          : new FakeChild({}, { code: 1, signal: null, error: "系统无法访问此文件。", errorCode: "1920" }),
      ),
      envOfWin, "win32",
    );
    const out = await exec("Get-Date", "C:\\work", 1000);
    expect(out.stdout).toBe("5.1");
    // The last candidate on the list is the one that ran: every earlier one
    // (PowerShell 7, then the PATH entry) refused to start.
    expect(out.executable).toBe("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
    expect(tried[tried.length - 1]).toBe(out.executable);
    expect(tried.length).toBe(3);
  });

  test("remembers the executable that worked, so later calls start there", async () => {
    const tried: string[] = [];
    const exec = createPwshExec(spawner(tried, () => new FakeChild({ stdout: "ok" }, { code: 0, signal: null })), envOfWin, "win32");
    await exec("a", "C:\\work", 1000);
    expect(tried.length).toBe(1);
    await exec("b", "C:\\work", 1000);
    expect(tried.length).toBe(2);
    expect(tried[1]).toBe(tried[0]);
  });

  test("recovers when the remembered executable disappears mid-session", async () => {
    // The first call settles the choice; afterwards that path is gone (PowerShell
    // uninstalled, a Store package swapped out). One dead cache entry must not
    // fail every later command for the rest of the session.
    let firstGone = false;
    const exec = createPwshExec((executable: string) => {
      if (!firstGone) {
        firstGone = true;
        const child = new FakeChild({ stdout: "first" }, { code: 0, signal: null });
        queueMicrotask(() => child.drive());
        return child;
      }
      if (!executable.endsWith("powershell.exe")) throw new Error("ENOENT");
      const child = new FakeChild({ stdout: "second" }, { code: 0, signal: null });
      queueMicrotask(() => child.drive());
      return child;
    }, envOfWin, "win32");
    const first = await exec("Get-Date", "C:\\work", 1000);
    expect(first.stdout).toBe("first");
    const second = await exec("Get-Date", "C:\\work", 1000);
    expect(second.stdout).toBe("second");
    expect(second.executable).toBe("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
  });

  test("a command that printed output and then failed is a result, not a launch failure", async () => {
    const exec = createPwshExec(spawner([], () => new FakeChild({ stdout: "half" }, { code: 3, signal: null })), envOfWin, "win32");
    const out = await exec("boom", "C:\\work", 1000);
    expect(out.code).toBe(3);
    expect(out.stdout).toBe("half");
  });

  test("classifies the runtime's deadline as a timeout, not as an exit code 1", async () => {
    const exec = createPwshExec(
      spawner([], () => new FakeChild({ stdout: "partial" }, { code: 1, signal: null, error: "process timed out", errorCode: "ETIMEDOUT" })),
      envOfWin, "win32",
    );
    const out = await exec("Start-Sleep 99", "C:\\work", 50);
    expect(out.timedOut).toBe(true);
    expect(out.aborted).toBe(false);
    expect(out.stdout).toBe("partial");
    // The runtime's note is not repeated: the timeout marker says it once.
    expect(out.stderr).toBe("");
  });

  test("a kill we sent is an abort, even though Windows reports no signal", async () => {
    const controller = new AbortController();
    const exec = createPwshExec((executable: string) => {
      void executable;
      const child = new FakeChild({ stdout: "partial" }, { code: 1, signal: null });
      // The interrupt lands while the command runs, exactly as a user's does;
      // the child then settles the way Windows settles a kill.
      setTimeout(() => {
        controller.abort();
        child.drive();
      }, 0);
      return child;
    }, envOfWin, "win32");
    const out = await exec("Start-Sleep 99", "C:\\work", 10_000, controller.signal);
    expect(out.aborted).toBe(true);
    expect(out.timedOut).toBe(false);
    // The platform's own report of a kill: exit code 1, no signal at all.
    expect(out.code).toBe(1);
  });

  test("an already-aborted call starts no process at all", async () => {
    let spawned = 0;
    const exec = createPwshExec(() => {
      spawned += 1;
      return new FakeChild({}, { code: 0, signal: null });
    }, envOfWin, "win32");
    const controller = new AbortController();
    controller.abort();
    const out = await exec("x", "C:\\work", 1000, controller.signal);
    expect(out.aborted).toBe(true);
    expect(spawned).toBe(0);
  });

  test("refuses a relative cwd, which the runtime cannot honour", async () => {
    const exec = createPwshExec(() => new FakeChild({}, { code: 0, signal: null }), envOfWin, "win32");
    await expect(exec("x", ".", 1000)).rejects.toThrow("cwd must be absolute");
  });

  test("a runtime error on a launched command reaches stderr", async () => {
    const exec = createPwshExec(
      spawner([], () => new FakeChild({ stdout: "out" }, { code: 1, signal: null, error: "output over the limit", errorCode: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" })),
      envOfWin, "win32",
    );
    const out = await exec("big", "C:\\work", 1000);
    expect(out.code).toBe(1);
    expect(out.timedOut).toBe(false);
    expect(out.stderr).toContain("[exec error ERR_CHILD_PROCESS_STDIO_MAXBUFFER] output over the limit");
  });
});