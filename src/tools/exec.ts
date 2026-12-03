/** The real command runner: `/bin/bash -lc`, streamed into one result. */

import process from "process";
import type { Exec, ExecResult } from "./types";

type Child = ReturnType<typeof process.spawn>;

/** Collects a child's streams and resolves once it exits. */
function collect(child: Child, signal?: AbortSignal): Promise<ExecResult> {
  let stdout = "";
  let stderr = "";
  return new Promise<ExecResult>((resolve) => {
    const onAbort = (): void => {
      child.kill();
    };
    signal?.addEventListener("abort", onAbort);
    if (signal?.aborted) child.kill();
    child.on("stdout", (text: string) => {
      stdout += text;
    });
    child.on("stderr", (text: string) => {
      stderr += text;
    });
    child.on("exit", (result) => {
      signal?.removeEventListener("abort", onAbort);
      if (result.error) {
        const code = result.errorCode === null || result.errorCode === undefined ? "" : result.errorCode;
        stderr += "[exec error" + (code.length > 0 ? " " + code : "") + "] " + result.error + "\n";
      }
      const code = result.code === null || result.code === undefined ? null : result.code;
      resolve({ stdout, stderr, code });
    });
  });
}

/** Runs `command` through bash in `cwd`, killed by the runtime after `timeoutMs`. */
export const processExec: Exec = (command, cwd, timeoutMs, signal) => {
  const child = process.spawn("/bin/bash", ["-lc", command], {
    cwd,
    timeoutMs: timeoutMs > 0 ? timeoutMs : null,
  });
  return collect(child, signal);
};

export default processExec;
