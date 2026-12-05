/**
 * skill: returns the body of one SKILL.md by name.
 *
 * Discovery is read-only (see ../skills.ts): the catalog of names is in the
 * system message, and this tool turns one name into the instructions
 * themselves. The skill's own directory is printed first, so a relative path
 * in the body (scripts/, references/) resolves without guessing.
 */

import { discoverSkills, findSkill, parseFrontmatter } from "../skills";
import { fsOf, reqString, resolvePath } from "./types";
import type { Tool, ToolContext } from "./types";

/** The body, headed by the directory it belongs to. */
function render(name: string, dir: string, file: string, body: string): string {
  const text = body.replace(/\s+$/, "");
  const head = "Skill: " + name + "\nDirectory: " + dir + "\nSkill file: " + file;
  return text.length === 0 ? head : head + "\n\n" + text;
}

export const skill: Tool = {
  name: "skill",
  description:
    "Loads one skill by name: returns the instructions of its SKILL.md, headed by the skill's directory. The names come from the system message.",
  parameters: {
    type: "object",
    properties: {
      name: { type: "string", description: "The skill to load, exactly as the system message lists it." },
    },
    required: ["name"],
    additionalProperties: false,
  },
  async run(args: Record<string, unknown>, ctx: ToolContext): Promise<string> {
    const wanted = reqString(args, "name");
    const fs = fsOf(ctx);
    // Discovery walks upwards from the working directory, so it must be absolute.
    const options = { fs, workdir: resolvePath(ctx, ".") };
    const found = await findSkill(wanted, options);
    if (found === null) {
      // A missing name is an answer, not a failure: the model can retry with a listed one.
      const names = (await discoverSkills(options)).map((candidate) => candidate.name);
      return "No skill named " + wanted + ". Available: " + (names.length === 0 ? "(none)" : names.join(", "));
    }
    let text = "";
    try {
      text = await fs.readFile(found.file, "utf8");
    } catch (err) {
      throw new Error("Cannot read skill " + found.name + ": " + (err instanceof Error ? err.message : String(err)));
    }
    return render(found.name, found.dir, found.file, parseFrontmatter(text).body);
  },
};

export default skill;
