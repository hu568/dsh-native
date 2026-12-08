/** The registry: the tools the loop offers, in the order the model sees them. */

import type { ToolSpec } from "../model";
import { bash } from "./bash";
import { edit } from "./edit";
import { glob } from "./glob";
import { grep } from "./grep";
import { ls } from "./ls";
import { pwsh } from "./pwsh";
import { read } from "./read";
import { skill } from "./skill";
import { webSearch } from "./web";
import { write } from "./write";
import type { Tool, ToolContext } from "./types";

/** Fixed at build time: no plugins, no discovery. A host appends its own tools. */
export const codingTools: Tool[] = [bash, pwsh, read, write, edit, ls, grep, glob, skill, webSearch];

/** The registry of the app itself: what an `Agent` offers when none is injected. */
export const tools: Tool[] = codingTools;

/** The same tools, shaped for the chat API; a host passes the tools it injected. */
export function specs(available: Tool[] = tools): ToolSpec[] {
  return available.map((tool) => ({
    type: "function",
    function: { name: tool.name, description: tool.description, parameters: tool.parameters },
  }));
}

/** Runs one of `available` by name; unknown names throw. */
export async function runToolOf(
  available: Tool[],
  name: string,
  args: Record<string, unknown>,
  ctx: ToolContext,
): Promise<string> {
  const tool = available.find((candidate) => candidate.name === name);
  if (tool === undefined) throw new Error("unknown tool: " + name);
  return tool.run(args, ctx);
}

/** Runs one tool of the app's own registry by name; unknown names throw. */
export async function runTool(
  name: string,
  args: Record<string, unknown>,
  ctx: ToolContext,
): Promise<string> {
  return runToolOf(tools, name, args, ctx);
}

export type { Tool, ToolContext };