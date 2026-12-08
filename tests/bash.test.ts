/**
 * The bash tool's rendering of how a command ended.
 *
 * The status line is the one place a model reads "did this fail?". On Windows a
 * force-kill is exit code 1 with no signal — indistinguishable from a command
 * that returned 1 — so the runner's measured facts have to win over the number.
 */

import { describe, expect, test } from "nsh/test";
import { statusLine } from "../src/tools/bash";

describe("the status line", () => {
  test("a command that ended by itself reports its own code", () => {
    expect(statusLine({ stdout: "", stderr: "", code: 0 })).toBe("exit code: 0");
    expect(statusLine({ stdout: "", stderr: "", code: 2 })).toBe("exit code: 2");
  });

  test("a child we aborted is reported as stopped, whatever code it settled with", () => {
    // Measured: the platform reports our kill as code 1, signal null. Reporting
    // "exit code: 1" would tell the model the command failed on its own.
    expect(statusLine({ stdout: "", stderr: "", code: 1, aborted: true })).toBe("exit code: signal");
    expect(statusLine({ stdout: "", stderr: "", code: null, aborted: true })).toBe("exit code: signal");
  });

  test("the runtime's deadline is the same kind of stop", () => {
    expect(statusLine({ stdout: "", stderr: "", code: 1, timedOut: true })).toBe("exit code: signal");
  });

  test("an exit with no status at all still says signal", () => {
    expect(statusLine({ stdout: "", stderr: "", code: null })).toBe("exit code: signal");
  });
});
