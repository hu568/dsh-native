/** Runs a shell command and hands the model the head of what it printed, clipped. */

import { config } from "../config";
import { processExec } from "./exec";
import type { RunOutcome } from "./exec";
import { clipLines, reqString, resolvePath } from "./types";
import type { Tool, ToolContext } from "./types";

/** Keeps at most `maxOutputLines` lines, marking the cut at the end. */
function clipOutput(text: string): string {
  const clipped = clipLines(text, config.maxLineLength);
  const lines = clipped.split("\n");
  if (lines.length <= config.maxOutputLines) return clipped;
  const kept = lines.slice(0, config.maxOutputLines).join("\n");
  return kept + "\n[truncated: showing " + config.maxOutputLines + " of " + lines.length + " lines]";
}

/**
 * The first line: how the command ended.
 *
 * A kill is not an exit status. The platform reports our own kill as exit code
 * 1 with no signal (on Windows there is no signal at all), which is
 * indistinguishable from a command that returned 1 — so the runner's measured
 * facts (`timedOut`, `aborted`) win over the number, and the wording stays the
 * one bash has always used (`signal`) so existing consumers keep reading the
 * same line. A command that ended on its own reports its own code.
 */
export function statusLine(result: RunOutcome): string {
  const stopped = result.timedOut === true || result.aborted === true;
  if (stopped) return "exit code: signal";
  return "exit code: " + (result.code === null ? "signal" : String(result.code));
}

/** The markers that say *why* a command was stopped, after the status line. */
function stopNotes(result: RunOutcome, timeoutMs: number): string[] {
  const notes: string[] = [];
  if (result.timedOut === true) notes.push("[timed out after " + timeoutMs + "ms]");
  if (result.aborted === true) notes.push("[stopped: interrupted before the command exited]");
  return notes;
}

export const bash: Tool = {
  name: "bash",
  description:
    "Runs a shell command in the workspace and returns its exit code, stdout and stderr. Commands time out after a while; prefer read/grep/glob over cat/find for large files. The host decides which shell runs it (nsh.json capabilities.process.execute), so on Windows it may not be bash at all.",
  parameters: {
    type: "object",
    properties: {
      command: { type: "string", description: "The command to run." },
    },
    required: ["command"],
    additionalProperties: false,
  },
  async run(args: Record<string, unknown>, ctx: ToolContext): Promise<string> {
    const command = reqString(args, "command");
    const cwd = resolvePath(ctx, ".");
    const exec = ctx.exec ?? processExec;
    // A launch failure is the loop's error to report, not a tool result of ours.
    const result = await exec(command, cwd, config.commandTimeoutMs, ctx.signal);
    const status = statusLine(result);
    const notes = stopNotes(result, config.commandTimeoutMs);
    const output = clipOutput(result.stdout + result.stderr);
    const body = output.length > 0 ? output : "(no output)";
    return [status, ...notes].join("\n") + "\n" + body;
  },
};

export default bash;
