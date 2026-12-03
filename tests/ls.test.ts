import { describe, expect, test } from "nsh/test";
import fs from "fs/promises";
import { join } from "path";
import { appRoot } from "../src/paths";
import { ls } from "../src/tools/ls";

const cwd = appRoot();

/** A throwaway directory beside the app: nsh only grants writes under the home directory. */
async function fixture(name: string, files: string[], dirs: string[]): Promise<string> {
  const root = join(cwd, ".nsh-ls-test-" + name + "-" + Date.now() + "-" + Math.random().toString(16).slice(2));
  await fs.mkdir(root, { recursive: true });
  for (const dir of dirs) await fs.mkdir(join(root, dir), { recursive: true });
  for (const file of files) await fs.writeFile(join(root, file), "x");
  return root;
}

/** nsh's fs has no recursive remove: clean up entry by entry. */
async function cleanup(root: string): Promise<void> {
  for (const entry of await fs.readdir(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) await cleanup(path);
    else await fs.unlink(path);
  }
  await fs.rmdir(root);
}

describe("ls tool", () => {
  test("sorts alphabetically, marks directories with a trailing slash", async () => {
    const root = await fixture("order", ["b.txt", "a.txt"], ["src", "Assets"]);
    try {
      const text = await ls.run({ path: root }, { cwd });
      // Case-insensitive, so "a.txt" comes before "Assets/" ('.' sorts before 's').
      expect(text.split("\n")).toEqual(["a.txt", "Assets/", "b.txt", "src/"]);
    } finally {
      await cleanup(root);
    }
  });

  test("lists dotfiles", async () => {
    const root = await fixture("dots", [".env", "visible.txt"], [".config"]);
    try {
      const text = await ls.run({ path: root }, { cwd });
      expect(text).toContain(".env");
      expect(text).toContain(".config/");
      expect(text).toContain("visible.txt");
    } finally {
      await cleanup(root);
    }
  });

  test("honours limit and says how to get more", async () => {
    const root = await fixture("limit", ["a", "b", "c", "d"], []);
    try {
      const text = await ls.run({ path: root, limit: 2 }, { cwd });
      expect(text.split("\n").slice(0, 2)).toEqual(["a", "b"]);
      expect(text).toContain("2 entries limit reached");
      expect(text).toContain("Use limit=4 for more");
    } finally {
      await cleanup(root);
    }
  });

  test("an empty directory says so", async () => {
    const root = await fixture("empty", [], []);
    try {
      expect(await ls.run({ path: root }, { cwd })).toBe("(empty directory)");
    } finally {
      await cleanup(root);
    }
  });

  test("a file, and a missing path, are errors", async () => {
    const root = await fixture("errors", ["file.txt"], []);
    try {
      await expect(ls.run({ path: join(root, "file.txt") }, { cwd })).rejects.toThrow("Not a directory");
      await expect(ls.run({ path: join(root, "nope") }, { cwd })).rejects.toThrow("Path not found");
    } finally {
      await cleanup(root);
    }
  });

  test("defaults to the workspace root", async () => {
    const root = await fixture("default", ["one"], []);
    try {
      expect(await ls.run({}, { cwd: root })).toBe("one");
    } finally {
      await cleanup(root);
    }
  });
});
