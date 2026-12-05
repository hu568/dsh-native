import { describe, expect, test } from "nsh/test";
import { cleanPath, createMemoryFs, parentOf, realFs } from "../src/fs";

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
});

describe("parentOf", () => {
  test("returns the directory above, normalized", () => {
    expect(parentOf("/a/b/c")).toBe("/a/b");
    expect(parentOf("/a/b/")).toBe("/a");
    expect(parentOf("/a")).toBe("/");
    expect(parentOf("/")).toBe("/");
  });
});

describe("memory fs: files", () => {
  test("reads what the seed put there, and reports missing files", async () => {
    const fs = createMemoryFs({ "/work/a.txt": "hello" });
    expect(await fs.readFile("/work/a.txt", "utf8")).toBe("hello");
    expect(await fs.readFile("/work/./a.txt", "utf8")).toBe("hello");
    await expect(fs.readFile("/work/nope.txt", "utf8")).rejects.toThrow("ENOENT");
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
