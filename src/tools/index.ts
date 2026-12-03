/** The registry: the tools the loop offers, in the order the model sees them. */

import type { ToolSpec } from "../model";
import { bash } from "./bash";
import { edit } from "./edit";
import { glob } from "./glob";
import { grep } from "./grep";
import { list } from "./list";
import { read } from "./read";
import { write } from "./write";
import type { Tool, ToolContext } from "./types";

/** Fixed at build time: no plugins, no discovery. */
export const tools: Tool[] = [bash, read, write, edit, list, grep, glob];

/** The same tools, shaped for the chat API. */
export function specs(): ToolSpec[] {
  return tools.map((tool) => ({
    type: "function",
    function: { name: tool.name, description: tool.description, parameters: tool.parameters },
  }));
}

/** Runs one tool by name; unknown names throw. */
export async function runTool(
  name: string,
  args: Record<string, unknown>,
  ctx: ToolContext,
): Promise<string> {
  const tool = tools.find((candidate) => candidate.name === name);
  if (tool === undefined) throw new Error("unknown tool: " + name);
  return tool.run(args, ctx);
}

export type { Tool, ToolContext };
