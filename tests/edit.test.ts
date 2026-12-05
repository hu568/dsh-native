import { describe, expect, test } from "nsh/test";
import { createMemoryFs } from "../src/fs";
import { edit } from "../src/tools/edit";

const cwd = "/work";

/** A memory fs with one file, and the context that reads that file back. */
function scratch(name: string, text: string): { fs: ReturnType<typeof createMemoryFs>; path: string; contents: () => Promise<string> } {
  const path = "/work/" + name;
  const fs = createMemoryFs({ [path]: text });
  return { fs, path, contents: () => fs.readFile(path, "utf8") };
}

describe("edit tool: single replacement", () => {
  test("replaces one occurrence with old_string/new_string", async () => {
    const { fs, path, contents } = scratch("one.txt", "const a = 1;\nconst b = 2;\n");
    const result = await edit.run({ path, old_string: "const b = 2;", new_string: "const b = 3;" }, { cwd, fs });
    expect(result).toBe("replaced 1 occurrence in " + path);
    expect(await contents()).toBe("const a = 1;\nconst b = 3;\n");
  });

  test("replaces every occurrence with replace_all", async () => {
    const { fs, path, contents } = scratch("all.txt", "x = 1;\ny = 1;\n");
    const result = await edit.run({ path, old_string: "1", new_string: "2", replace_all: true }, { cwd, fs });
    expect(result).toBe("replaced 2 occurrences in " + path);
    expect(await contents()).toBe("x = 2;\ny = 2;\n");
  });
});

describe("edit tool: edits array", () => {
  test("applies two non-overlapping edits in one call", async () => {
    const { fs, path, contents } = scratch("two.txt", "alpha one\nbeta two\ngamma three\n");
    const result = await edit.run(
      {
        path,
        edits: [
          { old_string: "alpha one", new_string: "ALPHA 1" },
          { old_string: "gamma three", new_string: "GAMMA 3" },
        ],
      },
      { cwd, fs },
    );
    expect(result).toBe("replaced 2 edits in " + path);
    expect(await contents()).toBe("ALPHA 1\nbeta two\nGAMMA 3\n");
  });

  test("matches every edit against the original text, not incrementally", async () => {
    const { fs, path, contents } = scratch("original.txt", "AAA BBB CCC");
    // Applying edit 1 first would turn the text into "BBB BBB CCC", making edit 2 ambiguous.
    const result = await edit.run(
      {
        path,
        edits: [
          { old_string: "AAA", new_string: "BBB" },
          { old_string: "BBB", new_string: "XXX" },
        ],
      },
      { cwd, fs },
    );
    expect(result).toBe("replaced 2 edits in " + path);
    expect(await contents()).toBe("BBB XXX CCC");
  });

  test("rejects an old_string that appears more than once", async () => {
    const { fs, path, contents } = scratch("dup.txt", "dup dup");
    await expect(edit.run({ path, edits: [{ old_string: "dup", new_string: "once" }] }, { cwd, fs })).rejects.toThrow(
      "edit 1: old_string appears 2 times in " + path,
    );
    expect(await contents()).toBe("dup dup");
  });

  test("rejects an old_string that is missing, naming the edit", async () => {
    const { fs, path, contents } = scratch("missing.txt", "hello world");
    await expect(
      edit.run(
        {
          path,
          edits: [
            { old_string: "hello", new_string: "hi" },
            { old_string: "absent", new_string: "nothing" },
          ],
        },
        { cwd, fs },
      ),
    ).rejects.toThrow("edit 2: old_string not found in " + path + ': "absent"');
    expect(await contents()).toBe("hello world");
  });

  test("rejects overlapping edits", async () => {
    const { fs, path, contents } = scratch("overlap.txt", "abcdef");
    await expect(
      edit.run(
        {
          path,
          edits: [
            { old_string: "abcd", new_string: "X" },
            { old_string: "cdef", new_string: "Y" },
          ],
        },
        { cwd, fs },
      ),
    ).rejects.toThrow("overlap in " + path);
    expect(await contents()).toBe("abcdef");
  });
});

describe("edit tool: arguments", () => {
  test("requires old_string/new_string or edits", async () => {
    const { fs, path } = scratch("args.txt", "text");
    await expect(edit.run({ path }, { cwd, fs })).rejects.toThrow(
      "edit needs either old_string/new_string or a non-empty edits array",
    );
  });

  test("rejects edits together with old_string", async () => {
    const { fs, path } = scratch("both.txt", "text");
    await expect(
      edit.run({ path, old_string: "text", new_string: "x", edits: [{ old_string: "text", new_string: "x" }] }, { cwd, fs }),
    ).rejects.toThrow("pass either old_string/new_string or edits, not both");
  });

  test("rejects replace_all together with edits", async () => {
    const { fs, path } = scratch("replace-all.txt", "text text");
    await expect(
      edit.run({ path, replace_all: true, edits: [{ old_string: "text", new_string: "x" }] }, { cwd, fs }),
    ).rejects.toThrow("replace_all applies to old_string, not edits");
  });

  test("keeps $ patterns in the replacement literal", async () => {
    const { fs, path, contents } = scratch("dollars.txt", "const price = OLD;\n");
    // String.replace() would read "$&" and "$1" as replacement patterns.
    await edit.run({ path, old_string: "OLD", new_string: '"$&" and $1 and $1$2' }, { cwd, fs });
    expect(await contents()).toBe('const price = "$&" and $1 and $1$2;\n');
  });

  test("accepts camelCase oldText/newText aliases", async () => {
    const { fs, path, contents } = scratch("aliases.txt", "before and after");
    const result = await edit.run(
      {
        path,
        edits: [
          { oldText: "before", newText: "BEFORE" },
          { oldText: "after", newText: "AFTER" },
        ],
      },
      { cwd, fs },
    );
    expect(result).toBe("replaced 2 edits in " + path);
    expect(await contents()).toBe("BEFORE and AFTER");
  });
});
