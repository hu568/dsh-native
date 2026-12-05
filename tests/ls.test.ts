import { describe, expect, test } from "nsh/test";
import { createMemoryFs } from "../src/fs";
import { ls } from "../src/tools/ls";

const cwd = "/work";

describe("ls tool", () => {
  test("sorts alphabetically, marks directories with a trailing slash", async () => {
    const fs = createMemoryFs({
      "/work/b.txt": "x",
      "/work/a.txt": "x",
      "/work/src/keep.txt": "x",
      "/work/Assets/keep.txt": "x",
    });
    const text = await ls.run({ path: "/work" }, { cwd, fs });
    // Case-insensitive, so "a.txt" comes before "Assets/" ('.' sorts before 's').
    expect(text.split("\n")).toEqual(["a.txt", "Assets/", "b.txt", "src/"]);
  });

  test("lists dotfiles", async () => {
    const fs = createMemoryFs({
      "/work/.env": "x",
      "/work/visible.txt": "x",
      "/work/.config/keep.txt": "x",
    });
    const text = await ls.run({ path: "/work" }, { cwd, fs });
    expect(text).toContain(".env");
    expect(text).toContain(".config/");
    expect(text).toContain("visible.txt");
  });

  test("honours limit and says how to get more", async () => {
    const fs = createMemoryFs({ "/work/a": "x", "/work/b": "x", "/work/c": "x", "/work/d": "x" });
    const text = await ls.run({ path: "/work", limit: 2 }, { cwd, fs });
    expect(text.split("\n").slice(0, 2)).toEqual(["a", "b"]);
    expect(text).toContain("2 entries limit reached");
    expect(text).toContain("Use limit=4 for more");
  });

  test("an empty directory says so", async () => {
    const fs = createMemoryFs();
    await fs.mkdir("/work/empty");
    expect(await ls.run({ path: "/work/empty" }, { cwd, fs })).toBe("(empty directory)");
  });

  test("a file, and a missing path, are errors", async () => {
    const fs = createMemoryFs({ "/work/file.txt": "x" });
    await expect(ls.run({ path: "/work/file.txt" }, { cwd, fs })).rejects.toThrow("Not a directory");
    await expect(ls.run({ path: "/work/nope" }, { cwd, fs })).rejects.toThrow("Path not found");
  });

  test("defaults to the workspace root", async () => {
    const fs = createMemoryFs({ "/work/one": "x" });
    expect(await ls.run({}, { cwd, fs })).toBe("one");
  });
});
