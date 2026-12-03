/** Runs a shell command and hands the model the tail of what it printed. */

import { config } from "../config";
import { processExec } from "./exec";
import { reqString, resolvePath } from "./types";
import type { Tool, ToolContext } from "./types";

/** Clips each line to the configured width and marks where it was cut. */
function clipLines(text: string, maxLineLength: number): string {
  if (maxLineLength <= 0) return text;
  return text
    .split("\n")
    .map((line) => (line.length > maxLineLength ? line.slice(0, maxLineLength) + " [truncated]" : line))
    .join("\n");
}

/** Keeps at most `maxOutputLines` lines, marking the cut at the end. */
function clipOutput(text: string): string {
  const clipped = clipLines(text, config.maxLineLength);
  const lines = clipped.split("\n");
  if (lines.length <= config.maxOutputLines) return clipped;
  const kept = lines.slice(0, config.maxOutputLines).join("\n");
  return kept + "\n[truncated: showing " + config.maxOutputLines + " of " + lines.length + " lines]";
}

export const bash: Tool = {
  name: "bash",
  description:
    "Runs a bash command in the workspace and returns its exit code, stdout and stderr. Commands time out after a while; prefer read/grep/glob over cat/find for large files.",
  parameters: {
    type: "object",
    properties: {
      command: { type: "string", description: "The bash command to run." },
    },
    required: ["command"],
    additionalProperties: false,
  },
  async run(args: Record<string, unknown>, ctx: ToolContext): Promise<string> {
    const command = reqString(args, "command");
    const cwd = resolvePath(ctx, ".");
    const exec = ctx.exec ?? processExec;
    // A launch failure is the loop's error to report, not a tool result of ours.
    const result = await exec(command, cwd, config.commandTimeoutMs);
    const status = result.code === null ? "signal" : String(result.code);
    const output = clipOutput(result.stdout + result.stderr);
    return "exit code: " + status + "\n" + (output.length > 0 ? output : "(no output)");
  },
};

export default bash;