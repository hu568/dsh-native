/** Writes a whole file, creating its directory first. */

import { dirname } from "path";
import { fsOf, reqString, reqText, resolvePath } from "./types";
import type { Tool, ToolContext } from "./types";

export const write: Tool = {
  name: "write",
  description: "Writes a file, replacing what was there and creating missing directories. Give the complete contents.",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "The file to write, relative to the workspace." },
      content: { type: "string", description: "The complete text of the file." },
    },
    required: ["path", "content"],
    additionalProperties: false,
  },
  async run(args: Record<string, unknown>, ctx: ToolContext): Promise<string> {
    const target = resolvePath(ctx, reqString(args, "path"));
    const content = reqText(args, "content");
    const fs = fsOf(ctx);
    const parent = dirname(target);
    if (parent.length > 0) await fs.mkdir(parent, { recursive: true });
    await fs.writeFile(target, content);
    const bytes = new TextEncoder().encode(content).length;
    return "wrote " + bytes + " bytes to " + target;
  },
};

export default write;