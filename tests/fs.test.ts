import { describe, expect, test } from "nsh/test";
import { join, resolve } from "path";
import { cleanPath, createMemoryFs, isRootPath, parentOf, realFs } from "../src/fs";

describe("cleanPath", () => {
  test("drops empty and dot parts, keeps the leading slash", () => {
    expect(cleanPath("/a//b/./c")).toBe("/a/b/c");
    expect(cleanPath("a/b/")).toBe("a/b");
    expect(cleanPath("/")).toBe("/");
    expect(cleanPath("")).toBe("");
  });

  test("folds .. but never above the root", () => {
    expect(cleanPath("/a/b/../c")).toBe("/a/c");
    expect(cleanPath("/../a")).toBe("/a");
    expect(cleanPath("a/../../b")).toBe("../b");
  });

  test("treats a backslash as a separator, so both spellings of one path meet", () => {
    // The measured Windows failure: a tool resolves through node:path and hands
    // back "D:\repo\work", while a memory fs was seeded with "D:\repo/work".
    // Two names for one file meant a seeded manifest could not be read.
    expect(cleanPath("D:\\a\\b")).toBe("D:/a/b");
    expect(cleanPath("D:\\a/b\\\\c")).toBe("D:/a/b/c");
    expect(cleanPath("/a\\b\\..\\c")).toBe("/a/c");
  });

  test("a drive letter is a root of its own", () => {
    expect(cleanPath("D:/")).toBe("D:/");
    expect(cleanPath("D:\\")).toBe("D:/");
    expect(cleanPath("d:")).toBe("d:/");
    expect(cleanPath("D:/a/../..")).toBe("D:/");
    // A drive is absolute: ".." cannot climb above it, unlike a relative path.
    expect(cleanPath("a/../../b")).toBe("../b");
  });
});

describe("parentOf", () => {
  test("returns the directory above, normalized", () => {
    expect(parentOf("/a/b/c")).toBe("/a/b");
    expect(parentOf("/a/b/")).toBe("/a");
    expect(parentOf("/a")).toBe("/");
    expect(parentOf("/")).toBe("/");
  });

  test("a drive root is a directory and its own parent", () => {
    // parentOf("D:/a") must not answer "D:" — that is a drive-relative
    // reference, not a directory, and walking from it never terminates.
    expect(parentOf("D:/a")).toBe("D:/");
    expect(parentOf("D:/a/b")).toBe("D:/a");
    expect(parentOf("D:/")).toBe("D:/");
    expect(parentOf("D:\\a\\b")).toBe("D:/a");
    expect(isRootPath("D:/")).toBe(true);
    expect(isRootPath("/")).toBe(true);
    expect(isRootPath("D:/a")).toBe(false);
  });
});

describe("memory fs: files", () => {
  test("reads what the seed put there, and reports missing files", async () => {
    const fs = createMemoryFs({ "/work/a.txt": "hello" });
    expect(await fs.readFile("/work/a.txt", "utf8")).toBe("hello");
    expect(await fs.readFile("/work/./a.txt", "utf8")).toBe("hello");
    await expect(fs.readFile("/work/nope.txt", "utf8")).rejects.toThrow("ENOENT");
  });

  test("a path built with join() and written with slashes name the same file", async () => {
    // The other measured Windows failure: the seed key came from appRoot() +
    // "/nsh.json" while the tool read join(appRoot(), "nsh.json").
    const root = resolve("/repo");
    const seeded = createMemoryFs({ [root + "/nsh.json"]: "{}" });
    expect(await seeded.readFile(join(root, "nsh.json"), "utf8")).toBe("{}");
    expect(await seeded.exists(join(root, "nsh.json"))).toBe(true);
    // And the other way round: written with join(), read with "/".
    const written = createMemoryFs();
    await written.mkdir(root, { recursive: true });
    await written.writeFile(join(root, "x.txt"), "hi");
    expect(await written.readFile(root + "/x.txt", "utf8")).toBe("hi");
  });

  test("writes, then reads back, and reports the size it counts", async () => {
    const fs = createMemoryFs();
    await fs.mkdir("/work", { recursive: true });
    await fs.writeFile("/work/new.txt", "abc");
    expect(fs.files.get("/work/new.txt")).toBe("abc");
    expect(await fs.readFile("/work/new.txt", "utf8")).toBe("abc");
    const info = await fs.stat("/work/new.txt");
    expect(info.isFile()).toBe(true);
    expect(info.isDirectory()).toBe(false);
    expect(info.size).toBe(3);
  });

  test("refuses to write into a directory that does not exist yet", async () => {
    const fs = createMemoryFs();
    await expect(fs.writeFile("/nowhere/a.txt", "x")).rejects.toThrow("ENOENT");
    await fs.mkdir("/nowhere", { recursive: true });
    await fs.writeFile("/nowhere/a.txt", "x");
    expect(await fs.readFile("/nowhere/a.txt", "utf8")).toBe("x");
  });

  test("exists and unlink", async () => {
    const fs = createMemoryFs({ "/work/a.txt": "x" });
    expect(await fs.exists("/work/a.txt")).toBe(true);
    await fs.unlink("/work/a.txt");
    expect(await fs.exists("/work/a.txt")).toBe(false);
    expect(await fs.readFile("/work/a.txt", "utf8").catch(() => null)).toBe(null);
  });
});

describe("memory fs: directories", () => {
  test("lists one level, marking directories", async () => {
    const fs = createMemoryFs({ "/work/a.txt": "x", "/work/sub/b.txt": "y" });
    const entries = await fs.readdir("/work");
    const names = entries.map((entry) => entry.name).sort();
    expect(names).toEqual(["a.txt", "sub"]);
    const sub = entries.find((entry) => entry.name === "sub");
    expect(sub?.isDirectory()).toBe(true);
    const file = entries.find((entry) => entry.name === "a.txt");
    expect(file?.isDirectory()).toBe(false);
  });

  test("a root listing sees the top level only", async () => {
    const fs = createMemoryFs({ "/work/sub/b.txt": "y" });
    const names = (await fs.readdir("/")).map((entry) => entry.name).sort();
    expect(names).toEqual(["work"]);
  });

  test("mkdir creates every missing parent", async () => {
    const fs = createMemoryFs();
    await fs.mkdir("/a/b/c", { recursive: true });
    expect(await fs.exists("/a")).toBe(true);
    expect(await fs.exists("/a/b")).toBe(true);
    expect((await fs.stat("/a/b/c")).isDirectory()).toBe(true);
  });

  test("stat on a missing path throws; readdir on a missing path throws", async () => {
    const fs = createMemoryFs();
    await expect(fs.stat("/gone")).rejects.toThrow("ENOENT");
    await expect(fs.readdir("/gone")).rejects.toThrow("ENOENT");
  });

  test("a tree seeded on a drive letter terminates, lists and nests", async () => {
    // The regression that stopped the whole suite: touchDirs walked up from
    // "D:/..." and only ever stopped at "/", so it spun on "D:/" for two seconds
    // and every case timed out. Seeding a drive-letter tree must finish fast.
    const fs = createMemoryFs({
      "D:\\repo\\work\\a.txt": "x",
      "D:/repo/work/sub/b.txt": "y",
    });
    expect(await fs.readFile("D:/repo/work/a.txt", "utf8")).toBe("x");
    expect((await fs.readdir("D:/repo/work")).map((entry) => entry.name).sort()).toEqual(["a.txt", "sub"]);
    expect(await fs.exists("D:/repo")).toBe(true);
    // The drive root is a directory too, and it is nobody's special case.
    expect((await fs.stat("D:/")).isDirectory()).toBe(true);
  });
});

describe("memory fs: rename", () => {
  test("moves the contents and removes the source", async () => {
    const fs = createMemoryFs({ "/a/one.txt": "text" });
    await fs.rename("/a/one.txt", "/a/two.txt");
    expect(await fs.readFile("/a/two.txt", "utf8")).toBe("text");
    expect(await fs.exists("/a/one.txt")).toBe(false);
  });

  test("renaming a missing file throws", async () => {
    const fs = createMemoryFs();
    await expect(fs.rename("/a/nope.txt", "/a/x.txt")).rejects.toThrow("ENOENT");
  });
});

describe("real fs", () => {
  test("has the same eight methods", () => {
    for (const name of ["readFile", "writeFile", "readdir", "stat", "mkdir", "exists", "rename", "unlink"]) {
      expect(typeof (realFs as unknown as Record<string, unknown>)[name]).toBe("function");
    }
  });
});
