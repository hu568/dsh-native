/**
 * The real command runner: the first shell this host actually grants, streamed
 * into one result.
 *
 * Four things here are measured on nsh 0.8.1, not assumed from Node:
 *
 * 1. `process.spawn` emits `stdout`, `stderr` and `exit` only — there is no
 *    `close` and no `error` event. Listening for `close` throws, and waiting
 *    for it hangs forever, so the result settles on `exit`.
 * 2. A child this code kills (the user's abort, or the runtime's deadline)
 *    settles as `code: 1, signal: null`. There is no signal number on Windows, so
 *    "we stopped it" cannot be recovered from the exit status: it has to be
 *    remembered from our own `kill()` / the runtime's `ETIMEDOUT` report. Such a
 *    child is reported with `code: null` — it never had a status of its own.
 * 3. `cwd` must be absolute and inside a `capabilities.fs.write` root; `"."`
 *    is rejected outright, so the working directory is resolved first.
 * 4. A shell that is not granted, or granted but not installed, throws before
 *    any child starts, and not always with a code: the desktop runtime reports a
 *    missing executable as "not found in the host PATH". Both mean "this
 *    candidate is unusable here", never "the command failed".
 *
 * The shell a host may run is the host's decision (`nsh.json` →
 * `capabilities.process.execute`), and a name that is not granted fails before
 * any child starts. The runner therefore walks a candidate list and keeps the
 * first one that launches; when none does, the error says where to grant one.
 * The candidate list itself is derived from the environment (a Git for Windows
 * install is found through `%ProgramFiles%` / `%LOCALAPPDATA%`), never from a
 * literal path of one machine, and `DSH_SHELL` names a shell to try first.
 */

import process from "process";
import { isAbsolute, join, resolve } from "path";
import { mergedEnvironment } from "../config";
import type { ExecResult } from "./types";

type Child = ReturnType<typeof process.spawn>;

/** What one command produced, with the two ways we stop one named out loud. */
export interface RunOutcome extends ExecResult {
  /**
   * The runtime ended it at the deadline (nsh reports `errorCode: ETIMEDOUT`).
   * Optional so a plain `Exec` implementation stays assignable.
   */
  timedOut?: boolean;
  /** This process ended it because the caller aborted the turn. */
  aborted?: boolean;
  /** The shell that ran it: the first candidate that actually launched. */
  shell?: string;
}

/** The shells a platform offers, most preferred first; `args` builds one command's argv. */
export interface ShellCandidate {
  /** The executable name or absolute path, as `capabilities.process.execute` lists it. */
  executable: string;
  /** Why this one is ahead of the next, for the error message and the docs. */
  note: string;
}

/**
 * bash's argv for one command: `-lc` so the login profile's PATH is present.
 * Exported because the pwsh executor starts its own interpreter and the docs
 * quote the same shape.
 */
export const BASH_ARGS: readonly string[] = ["-lc"];

/**
 * The bash-shaped shells of one platform, most preferred first.
 *
 * Windows order is the measured one: a bare `bash` resolves through PATH to
 * `%SystemRoot%\System32\bash.exe` (WSL), which answers with `/mnt/c/...`
 * paths — not the tree this app's file tools speak — and took 6.5 s to start on
 * the machine this was measured on. Git for Windows' bash answers with
 * `/c/...` / `/d/...`, which map straight back to the drives, and started in
 * 0.6 s, so it is tried first when the environment proves where it is.
 */
export function shellCandidates(
  platform: string = process.platform,
  env: Record<string, string> = environment(),
): ShellCandidate[] {
  const windows = platform === "windows" || platform === "win32";
  const candidates: ShellCandidate[] = [];
  const add = (executable: string, note: string): void => {
    if (executable.length === 0) return;
    if (candidates.some((candidate) => candidate.executable === executable)) return;
    candidates.push({ executable, note });
  };
  // An explicit choice wins over the platform's guess: a host that names one
  // shell means it, and a name here that is not granted still fails loudly.
  // DeepSeek Harness itself exports DSH_SHELL=1 to mark a shell environment;
  // that is a marker, not an executable, so numeric values are ignored.
  const named = (env["DSH_SHELL"] ?? "").trim();
  if (named.length > 0 && !/^\d+$/.test(named)) add(named, "named by DSH_SHELL");
  if (windows) {
    // Derived, not hardcoded: a Git for Windows install lives under the system
    // Program Files or the per-user Programs folder, whichever the env proves.
    const programFiles = (env["ProgramFiles"] ?? env["ProgramW6432"] ?? "").trim();
    if (programFiles.length > 0) add(join(programFiles, "Git", "bin", "bash.exe"), "Git for Windows, machine-wide");
    const localAppData = (env["LOCALAPPDATA"] ?? "").trim();
    if (localAppData.length > 0) add(join(localAppData, "Programs", "Git", "bin", "bash.exe"), "Git for Windows, per user");
  } else {
    add("/bin/bash", "the system bash");
  }
  add("bash", windows ? "PATH's bash (usually WSL on Windows)" : "PATH's bash");
  if (!windows) add("sh", "the POSIX shell as the last resort");
  return candidates;
}

/** The environment as the host grants it, with `.env` laid over it; `{}` when there is none. */
function environment(): Record<string, string> {
  try {
    return mergedEnvironment();
  } catch {
    return {};
  }
}

/** The shell that last launched; null until a command runs. */
let chosen: ShellCandidate | null = null;

/** Forgets the remembered shell; a host that edits nsh.json at run time needs this. */
export function resetShell(): void {
  chosen = null;
}

/**
 * Whether an error means "this shell is unusable here", not "the command failed".
 *
 * The desktop runtime names the two ways a candidate can be absent, and it does
 * not always attach a code: a granted-but-missing executable rejects with no
 * `code` at all, only "executable `pwsh` was not found in the host PATH". The
 * message is the runtime's own wording, so it is matched as a last resort.
 */
export function unusableShell(err: unknown): boolean {
  const code = typeof err === "object" && err !== null ? (err as { code?: unknown }).code : undefined;
  if (code === "ERR_ACCESS_DENIED" || code === "ENOENT" || code === "EACCES") return true;
  return /not found in the host PATH|is not granted by capabilities\.process\.execute/i.test(message(err));
}

/** One line of a thrown value, so a skipped shell can say why. */
function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * The runtime's exit report as an outcome.
 *
 * nsh hands one object (`{ code, signal, error, errorCode }`); Node hands
 * `(code, signal)` as two arguments. Both are read, because this module is the
 * seam a Node host may inject too.
 *
 * `killedByUs` is passed in on purpose: the platform reports a kill as a plain
 * exit code 1 with no signal at all (there is no signal number on Windows), so
 * the honest evidence that "we stopped it" is that we called `kill()` or the
 * runtime reported its own deadline. A stopped child's `code` is then null: it
 * never had an exit status of its own, and reporting "1" would make every
 * interrupted command look like a command that failed.
 */
export function outcomeOf(exit: unknown, killedByUs: boolean): RunOutcome {
  const record = typeof exit === "object" && exit !== null ? (exit as Record<string, unknown>) : {};
  const rawCode = record.code;
  const errorCode = typeof record.errorCode === "string" ? record.errorCode : "";
  const error = typeof record.error === "string" ? record.error : "";
  const deadline = errorCode === "ETIMEDOUT" || /timed out/i.test(error);
  const outcome: RunOutcome = {
    stdout: "",
    stderr: "",
    // A child we ended never reported a status: the runtime's 1 is its own
    // bookkeeping, not the command's answer.
    code: killedByUs || deadline ? null : typeof rawCode === "number" ? rawCode : 1,
  };
  if (deadline) outcome.timedOut = true;
  if (killedByUs) outcome.aborted = true;
  if (error.length > 0) {
    outcome.stderr += "[exec error" + (errorCode.length > 0 ? " " + errorCode : "") + "] " + error + "\n";
  }
  return outcome;
}

/**
 * `cwd` as the runtime demands it: absolute, no parent traversal to resolve.
 *
 * A relative cwd (`"."`, or a tool falling back to one) is rejected by
 * `process.spawn` with "filesystem paths must be absolute", so it is resolved
 * against this process's own directory before the spawn. "" resolves the same
 * way the runtime does.
 */
export function absoluteCwd(cwd: string): string {
  const trimmed = cwd.trim();
  if (trimmed.length > 0 && isAbsolute(trimmed)) return trimmed;
  return resolve(trimmed);
}

/**
 * Collects a child's streams and settles once it exits.
 *
 * `exit` is the only completion event the runtime has: there is no `close` to
 * wait for (and listening for one throws), and no `error` event, so the exit
 * report is where both the status and the reason come from.
 */
function collect(child: Child, stopped: () => boolean): Promise<RunOutcome> {
  let stdout = "";
  let stderr = "";
  return new Promise<RunOutcome>((settle) => {
    child.on("stdout", (text: string) => {
      stdout += text;
    });
    child.on("stderr", (text: string) => {
      stderr += text;
    });
    child.on("exit", (exit: unknown) => {
      const outcome = outcomeOf(exit, stopped());
      // The output stays as it arrived: the runtime's report carries the reason,
      // and what the command printed before it ended is the model's best
      // evidence of what happened.
      settle({ ...outcome, stdout, stderr: stderr + outcome.stderr });
    });
  });
}

/**
 * What to tell a caller whose host grants no shell at all.
 *
 * The reader of this error is the person who has to fix it, so it names the
 * file and the key rather than only the shells that were tried: on Windows the
 * usual cause is a manifest that still grants only `/bin/bash`.
 */
/** Exported so a test can pin the wording without starting a process. */
export function noShellError(skipped: readonly string[]): Error {
  const tried = skipped.length === 0 ? "nothing was granted" : skipped.join("; ");
  return new Error(
    "no shell this app may run (" + tried + "). "
      + "Add the shell you want to nsh.json under capabilities.process.execute — "
      + "for example \"bash\", \"C:\\\\Program Files\\\\Git\\\\bin\\\\bash.exe\" or \"powershell.exe\" — "
      + "or set DSH_SHELL to name the one to try first. The pwsh tool needs no shell at all.",
  );
}

/** Runs `command` through the first granted shell in `cwd`, killed after `timeoutMs`. */
export const processExec = async (
  command: string,
  cwd: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<RunOutcome> => {
  const skipped: string[] = [];
  const workdir = absoluteCwd(cwd);
  for (const candidate of chosen === null ? shellCandidates() : [chosen]) {
    // Whether the kill was ours. The platform reports a killed child as exit
    // code 1 with no signal, so this flag is the only evidence, and it has to
    // outlive the listener that set it.
    let killedByUs = signal?.aborted === true;
    const child = spawnCandidate(candidate, command, workdir, timeoutMs, skipped);
    if (child === null) {
      // A cached shell that stopped being usable must not poison every later
      // call: drop it and let the next command walk the list again.
      if (chosen === candidate) chosen = null;
      continue;
    }
    const onAbort = (): void => {
      killedByUs = true;
      child.kill();
    };
    signal?.addEventListener("abort", onAbort);
    if (signal?.aborted === true) child.kill();
    try {
      chosen = candidate;
      const outcome = await collect(child, () => killedByUs);
      return { ...outcome, shell: candidate.executable };
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }
  }
  throw noShellError(skipped);
};

/**
 * Starts one candidate, or null when this host cannot run it.
 *
 * The spawn throws synchronously for a shell that is not granted or not
 * installed. That is a fact about the candidate, not about the command, so it is
 * recorded and the caller moves to the next one; anything else is a real
 * failure and is thrown.
 */
function spawnCandidate(
  candidate: ShellCandidate,
  command: string,
  workdir: string,
  timeoutMs: number,
  skipped: string[],
): Child | null {
  try {
    return process.spawn(candidate.executable, [...BASH_ARGS, command], {
      cwd: workdir,
      timeoutMs: timeoutMs > 0 ? timeoutMs : null,
    });
  } catch (err) {
    if (!unusableShell(err)) throw err;
    skipped.push(candidate.executable + " (" + candidate.note + "): " + message(err));
    return null;
  }
}

export default processExec;
