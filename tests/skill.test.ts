import { describe, expect, test } from "nsh/test";
import { resolve } from "path";
import { cleanPath, createMemoryFs } from "../src/fs";
import { catalogText, discoverSkills, findSkill, parseFrontmatter, repoRoot, skillCatalogLine } from "../src/skills";
import { codingTools } from "../src/tools";
import { skill } from "../src/tools/skill";

/** A SKILL.md with the given frontmatter fields under an optional body. */
function skillFile(fields: { name?: string; description?: string }, body = "Body of the skill."): string {
  const lines = ["---"];
  if (fields.name !== undefined) lines.push("name: " + fields.name);
  if (fields.description !== undefined) lines.push("description: " + fields.description);
  lines.push("---", "", body, "");
  return lines.join("\n");
}

/**
 * The repository and the working directory the memory-tree cases use, in the
 * spelling the file system itself normalizes to (see `cleanPath`): absolute on
 * every platform, and joined with "/".
 *
 * Both halves matter. A bare "/repo" would reach the disk's own root on Windows
 * rather than this tree, and a `resolve`d "D:\\repo\\work" is a different string
 * from the "D:/repo/work" the normalized keys carry, so the two would never meet.
 */
const REPO = cleanPath(resolve("/repo"));
const WORK = REPO + "/work";

/** A tree with a repository and a working directory inside it. */
function tree(): ReturnType<typeof createMemoryFs> {
  return createMemoryFs({
    [REPO + "/.git/HEAD"]: "ref: refs/heads/main\n",
    [REPO + "/.agents/skills/repo-only/SKILL.md"]: skillFile({ name: "repo-only", description: "Declared at the repository root." }),
    [REPO + "/.agents/skills/shared/SKILL.md"]: skillFile({ name: "shared", description: "The far copy." }, "From the repo."),
    [WORK + "/.agents/skills/shared/SKILL.md"]: skillFile({ name: "shared", description: "The near copy." }, "From the work dir."),
    [WORK + "/.agents/skills/tidy/SKILL.md"]: skillFile(
      { name: "tidy", description: "Keeps the work dir clean." },
      "# Tidy\n\nRun ./scripts/tidy.sh.",
    ),
  });
}

describe("skill frontmatter", () => {
  test("reads name and description, and keeps the body", () => {
    const document = parseFrontmatter(skillFile({ name: "daily-task", description: "生成每日任务单。" }, "# 标题\n\n正文。"));
    expect(document.name).toBe("daily-task");
    expect(document.description).toBe("生成每日任务单。");
    expect(document.body).toBe("# 标题\n\n正文。\n");
  });

  test("strips quotes, and drops a trailing comment", () => {
    const quoted = parseFrontmatter("---\nname: 'quoted'\ndescription: \"A quoted one.\"\n---\nbody");
    expect(quoted.name).toBe("quoted");
    expect(quoted.description).toBe("A quoted one.");
    const commented = parseFrontmatter("---\nname: bare # a comment\n---\nbody");
    expect(commented.name).toBe("bare");
  });

  test("ignores nested fields, so no YAML parser is needed", () => {
    const text = [
      "---",
      "name: nested",
      "description: Has a map under it.",
      "allowed-tools:",
      "  - bash",
      "  - read",
      "metadata:",
      "  owner: someone",
      "---",
      "body",
    ].join("\n");
    const document = parseFrontmatter(text);
    expect(document.name).toBe("nested");
    expect(document.description).toBe("Has a map under it.");
    expect(document.body).toBe("body");
  });

  test("a file with no frontmatter is all body", () => {
    const document = parseFrontmatter("# Just markdown\n");
    expect(document.name).toBe("");
    expect(document.body).toBe("# Just markdown\n");
    // An unclosed block is not frontmatter either.
    expect(parseFrontmatter("---\nname: x\n").name).toBe("");
  });
});

describe("skill discovery", () => {
  test("lists the skills of the working directory and the repository", async () => {
    const fs = tree();
    const found = await discoverSkills({ fs, workdir: WORK, homeDir: "" });
    expect(found.map((entry) => entry.name)).toEqual(["repo-only", "shared", "tidy"]);
    expect(found.find((entry) => entry.name === "repo-only")?.source).toBe("repo");
    expect(found.find((entry) => entry.name === "tidy")?.source).toBe("workdir");
  });

  test("a duplicate name resolves to the nearest copy", async () => {
    const fs = tree();
    const found = await findSkill("shared", { fs, workdir: WORK, homeDir: "" });
    expect(found?.dir).toBe(WORK + "/.agents/skills/shared");
    expect(found?.source).toBe("workdir");
  });

  test("a missing directory, a file without SKILL.md and a broken file are skipped", async () => {
    const fs = createMemoryFs({
      "/work/.agents/skills/not-a-skill/readme.txt": "no SKILL.md here\n",
      "/work/.agents/skills/plain-file": "this is a file, not a directory\n",
    });
    expect(await discoverSkills({ fs, workdir: "/work", homeDir: "" })).toEqual([]);
    expect(await discoverSkills({ fs, workdir: "/nowhere", homeDir: "" })).toEqual([]);
    // A root that is not there at all is not an error.
    expect(await skillCatalogLine({ fs, workdir: "/nowhere", homeDir: "" })).toBe("");
  });

  test("a skill without a name falls back to its directory name, and one without a description still lists", async () => {
    const fs = createMemoryFs({
      "/work/.agents/skills/nameless/SKILL.md": "---\ndescription: Named by its directory.\n---\nbody\n",
      "/work/.agents/skills/silent/SKILL.md": "---\nname: silent\n---\nbody\n",
    });
    const found = await discoverSkills({ fs, workdir: "/work", homeDir: "" });
    expect(found.map((entry) => entry.name)).toEqual(["nameless", "silent"]);
    expect(found.find((entry) => entry.name === "silent")?.description).toBe("");
    const catalog = await skillCatalogLine({ fs, workdir: "/work", homeDir: "" });
    expect(catalog.split("\n").slice(1)).toEqual(["- nameless: Named by its directory.", "- silent"]);
    // The same text without touching the file system, for a synchronous system prompt.
    expect(catalogText(found)).toBe(catalog);
    expect(catalogText([])).toBe("");
  });

  test("the repository root is the first directory above the workdir holding .git", async () => {
    const fs = tree();
    expect(await repoRoot(fs, WORK)).toBe(REPO);
    expect(await repoRoot(fs, resolve("/elsewhere"))).toBe("");
  });

  test("the user root is searched last, and an unreadable home is not an error", async () => {
    const home = resolve("/home/me");
    const fs = createMemoryFs({
      [home + "/.agents/skills/personal/SKILL.md"]: skillFile({ name: "personal", description: "A user-level skill." }),
      [REPO + "/.git/HEAD"]: "x",
      [WORK + "/.agents/skills/shared/SKILL.md"]: skillFile({ name: "shared", description: "The near copy." }),
    });
    const found = await discoverSkills({ fs, workdir: WORK, homeDir: home });
    expect(found.map((entry) => entry.name)).toEqual(["personal", "shared"]);
    expect(found.find((entry) => entry.name === "shared")?.description).toBe("The near copy.");
    // No home: the same question, one less root.
    const without = await discoverSkills({ fs, workdir: WORK, homeDir: "" });
    expect(without.map((entry) => entry.name)).toEqual(["shared"]);
  });
});

describe("skill tool", () => {
  test("is part of the registry the loop offers", () => {
    expect(codingTools.some((tool) => tool.name === "skill")).toBe(true);
    expect(skill.parameters.required).toEqual(["name"]);
  });

  test("returns the body, headed by the skill's directory", async () => {
    const fs = tree();
    const text = await skill.run({ name: "tidy" }, { cwd: WORK, fs });
    expect(text).toContain("Directory: " + WORK + "/.agents/skills/tidy");
    expect(text).toContain("Skill file: " + WORK + "/.agents/skills/tidy/SKILL.md");
    expect(text).toContain("# Tidy");
    expect(text).toContain("./scripts/tidy.sh");
    // The frontmatter itself is not part of the instructions.
    expect(text).not.toContain("description:");
  });

  test("returns the near copy when two skills share a name", async () => {
    const fs = tree();
    expect(await skill.run({ name: "shared" }, { cwd: WORK, fs })).toContain("From the work dir.");
  });

  test("an unknown name lists what is available instead of throwing", async () => {
    const fs = tree();
    const text = await skill.run({ name: "nope" }, { cwd: WORK, fs });
    expect(text.startsWith("No skill named nope. Available: "));
    expect(text).toContain("tidy");
    expect(text).toContain("repo-only");
  });

  test("an empty tree answers with (none), and a missing name is an error", async () => {
    const fs = createMemoryFs();
    expect(await skill.run({ name: "nope" }, { cwd: "/nowhere", fs })).toBe("No skill named nope. Available: (none)");
    await expect(skill.run({}, { cwd: "/nowhere", fs })).rejects.toThrow("missing argument: name");
  });

  test("explicit roots replace the search, nearest first", async () => {
    const fs = createMemoryFs({
      "/near/.agents/skills/one/SKILL.md": skillFile({ name: "one", description: "Near." }, "near body"),
      "/far/.agents/skills/one/SKILL.md": skillFile({ name: "one", description: "Far." }, "far body"),
    });
    const roots = [
      { dir: "/near/.agents/skills", source: "workdir" as const },
      { dir: "/far/.agents/skills", source: "repo" as const },
    ];
    const found = await discoverSkills({ fs, workdir: "/nowhere", homeDir: "", roots });
    expect(found.map((entry) => entry.name)).toEqual(["one"]);
    expect(found[0].description).toBe("Near.");
  });

  // The default fs is the real one: a directory that is not there is still an answer, not a throw.
  // What the answer lists depends on the machine (a granted home directory brings
  // the user's own skills), so the assertion is on the shape, not on "(none)".
  test("falls back to the real fs without throwing on a missing tree", async () => {
    expect(await discoverSkills({ workdir: "/definitely/not/here", homeDir: "" })).toEqual([]);
    const text = await skill.run({ name: "nope" }, { cwd: "/definitely/not/here" });
    expect(text.startsWith("No skill named nope. Available: ")).toBe(true);
  });
});
