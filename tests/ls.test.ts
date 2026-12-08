import { describe, expect, test } from "nsh/test";
import { resolve } from "path";
import { cleanPath, createMemoryFs } from "../src/fs";
import { ls } from "../src/tools/ls";

/**
 * The work directory in the spelling the file system normalizes to (see
 * `cleanPath`): absolute on every platform, "/" between segments. Keys and tool
 * arguments are both built from it, so no case depends on how this platform
 * happens to write a bare "/work".
 */
const cwd = cleanPath(resolve("/work"));
const at = (...parts: string[]): string => cwd + "/" + parts.join("/");

/** A memory fs seeded under the work directory from "path = text" pairs. */
function tree(files: Record<string, string>): ReturnType<typeof createMemoryFs> {
  const seed: Record<string, string> = {};
  for (const [path, text] of Object.entries(files)) seed[at(path)] = text;
  return createMemoryFs(seed);
}

describe("ls tool", () => {
  test("sorts alphabetically, marks directories with a trailing slash", async () => {
    const fs = tree({
      "b.txt": "x",
      "a.txt": "x",
      "src/keep.txt": "x",
      "Assets/keep.txt": "x",
    });
    const text = await ls.run({ path: cwd }, { cwd, fs });
    // Case-insensitive, so "a.txt" comes before "Assets/" ('.' sorts before 's').
    expect(text.split("\n")).toEqual(["a.txt", "Assets/", "b.txt", "src/"]);
  });

  test("lists dotfiles", async () => {
    const fs = tree({
      ".env": "x",
      "visible.txt": "x",
      ".config/keep.txt": "x",
    });
    const text = await ls.run({ path: cwd }, { cwd, fs });
    expect(text).toContain(".env");
    expect(text).toContain(".config/");
    expect(text).toContain("visible.txt");
  });

  test("honours limit and says how to get more", async () => {
    const fs = tree({ a: "x", b: "x", c: "x", d: "x" });
    const text = await ls.run({ path: cwd, limit: 2 }, { cwd, fs });
    expect(text.split("\n").slice(0, 2)).toEqual(["a", "b"]);
    expect(text).toContain("2 entries limit reached");
    expect(text).toContain("Use limit=4 for more");
  });

  test("an empty directory says so", async () => {
    const fs = createMemoryFs();
    await fs.mkdir(at("empty"));
    expect(await ls.run({ path: at("empty") }, { cwd, fs })).toBe("(empty directory)");
  });

  test("a file, and a missing path, are errors", async () => {
    const fs = tree({ "file.txt": "x" });
    await expect(ls.run({ path: at("file.txt") }, { cwd, fs })).rejects.toThrow("Not a directory");
    await expect(ls.run({ path: at("nope") }, { cwd, fs })).rejects.toThrow("Path not found");
  });

  test("defaults to the workspace root", async () => {
    const fs = tree({ one: "x" });
    expect(await ls.run({}, { cwd, fs })).toBe("one");
  });
});
