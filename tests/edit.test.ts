import { afterAll, describe, expect, test } from "nsh/test";
import fs from "fs/promises";
import process from "process";
import { appRoot } from "../src/paths";
import { edit } from "../src/tools/edit";

// The system temporary directory, when the runtime grants writes there.
const tmp = process.env.TMPDIR ?? "/tmp";

// nsh only grants writes under the home directory, so fall back to a scratch
// directory beside the app when a write to `tmp` is refused.
let base: string | undefined;

let counter = 0;

/** Every file `tempFile` made, removed once the tests finish. */
const created: string[] = [];

/** Writes `text` to a fresh temporary file and returns its absolute path. */
async function tempFile(text: string): Promise<string> {
  counter += 1;
  const name = "nsh-edit-test-" + Date.now() + "-" + counter + ".txt";
  let path = base === undefined ? tmp + "/" + name : base + "/" + name;
  if (base === undefined) {
    try {
      await fs.writeFile(path, text);
      base = tmp;
    } catch {
      base = appRoot();
      path = base + "/" + name;
      await fs.writeFile(path, text);
    }
  } else {
    await fs.writeFile(path, text);
  }
  created.push(path);
  return path;
}

afterAll(async () => {
  for (const path of created) if (await fs.exists(path)) await fs.unlink(path);
});

/** The file's current contents. */
function contents(path: string): Promise<string> {
  return fs.readFile(path, { encoding: "utf8" });
}

const ctx = { cwd: tmp };

describe("edit tool: single replacement", () => {
  test("replaces one occurrence with old_string/new_string", async () => {
    const path = await tempFile("const a = 1;\nconst b = 2;\n");
    const result = await edit.run({ path, old_string: "const b = 2;", new_string: "const b = 3;" }, ctx);
    expect(result).toBe("replaced 1 occurrence in " + path);
    expect(await contents(path)).toBe("const a = 1;\nconst b = 3;\n");
  });

  test("replaces every occurrence with replace_all", async () => {
    const path = await tempFile("x = 1;\ny = 1;\n");
    const result = await edit.run({ path, old_string: "1", new_string: "2", replace_all: true }, ctx);
    expect(result).toBe("replaced 2 occurrences in " + path);
    expect(await contents(path)).toBe("x = 2;\ny = 2;\n");
  });
});

describe("edit tool: edits array", () => {
  test("applies two non-overlapping edits in one call", async () => {
    const path = await tempFile("alpha one\nbeta two\ngamma three\n");
    const result = await edit.run(
      {
        path,
        edits: [
          { old_string: "alpha one", new_string: "ALPHA 1" },
          { old_string: "gamma three", new_string: "GAMMA 3" },
        ],
      },
      ctx,
    );
    expect(result).toBe("replaced 2 edits in " + path);
    expect(await contents(path)).toBe("ALPHA 1\nbeta two\nGAMMA 3\n");
  });

  test("matches every edit against the original text, not incrementally", async () => {
    const path = await tempFile("AAA BBB CCC");
    // Applying edit 1 first would turn the text into "BBB BBB CCC", making edit 2 ambiguous.
    const result = await edit.run(
      {
        path,
        edits: [
          { old_string: "AAA", new_string: "BBB" },
          { old_string: "BBB", new_string: "XXX" },
        ],
      },
      ctx,
    );
    expect(result).toBe("replaced 2 edits in " + path);
    expect(await contents(path)).toBe("BBB XXX CCC");
  });

  test("rejects an old_string that appears more than once", async () => {
    const path = await tempFile("dup dup");
    await expect(edit.run({ path, edits: [{ old_string: "dup", new_string: "once" }] }, ctx)).rejects.toThrow(
      "edit 1: old_string appears 2 times in " + path,
    );
    expect(await contents(path)).toBe("dup dup");
  });

  test("rejects an old_string that is missing, naming the edit", async () => {
    const path = await tempFile("hello world");
    await expect(
      edit.run(
        {
          path,
          edits: [
            { old_string: "hello", new_string: "hi" },
            { old_string: "absent", new_string: "nothing" },
          ],
        },
        ctx,
      ),
    ).rejects.toThrow("edit 2: old_string not found in " + path + ': "absent"');
    expect(await contents(path)).toBe("hello world");
  });

  test("rejects overlapping edits", async () => {
    const path = await tempFile("abcdef");
    await expect(
      edit.run(
        {
          path,
          edits: [
            { old_string: "abcd", new_string: "X" },
            { old_string: "cdef", new_string: "Y" },
          ],
        },
        ctx,
      ),
    ).rejects.toThrow("overlap in " + path);
    expect(await contents(path)).toBe("abcdef");
  });
});

describe("edit tool: arguments", () => {
  test("requires old_string/new_string or edits", async () => {
    const path = await tempFile("text");
    await expect(edit.run({ path }, ctx)).rejects.toThrow(
      "edit needs either old_string/new_string or a non-empty edits array",
    );
  });

  test("rejects edits together with old_string", async () => {
    const path = await tempFile("text");
    await expect(
      edit.run({ path, old_string: "text", new_string: "x", edits: [{ old_string: "text", new_string: "x" }] }, ctx),
    ).rejects.toThrow("pass either old_string/new_string or edits, not both");
  });

  test("rejects replace_all together with edits", async () => {
    const path = await tempFile("text text");
    await expect(
      edit.run({ path, replace_all: true, edits: [{ old_string: "text", new_string: "x" }] }, ctx),
    ).rejects.toThrow("replace_all applies to old_string, not edits");
  });

  test("keeps $ patterns in the replacement literal", async () => {
    const path = await tempFile("const price = OLD;\n");
    // String.replace() would read "$&" and "$1" as replacement patterns.
    await edit.run({ path, old_string: "OLD", new_string: '"$&" and $1 and $1$2' }, ctx);
    expect(await contents(path)).toBe('const price = "$&" and $1 and $1$2;\n');
  });

  test("accepts camelCase oldText/newText aliases", async () => {
    const path = await tempFile("before and after");
    const result = await edit.run(
      {
        path,
        edits: [
          { oldText: "before", newText: "BEFORE" },
          { oldText: "after", newText: "AFTER" },
        ],
      },
      ctx,
    );
    expect(result).toBe("replaced 2 edits in " + path);
    expect(await contents(path)).toBe("BEFORE and AFTER");
  });
});
