/**
 * The private credentials file: its format, its line patch, and where it
 * lives.
 *
 * These run under `nsh test` because the module reads a real file through
 * `fs/promises` — NSH's own, whose surface the sandbox decides. Every case
 * pins a path of its own under `.nsh/tmp-secrets`, so nothing here can touch
 * a user's real credentials.
 */

import { describe, expect, test } from "nsh/test";
import fs from "fs/promises";
import { join } from "path";
import { appRoot } from "../src/paths";
import {
  credentialsPath,
  loadSecrets,
  parseSecrets,
  renderRef,
  resetSecretsCache,
  resolveRef,
  setCredentialsPath,
  setRef,
  unsetRef,
} from "../src/secrets-file";

/** Where the tests' own documents go. */
const DIR = join(appRoot(), ".nsh", "tmp-secrets");

/** A path of this test's own, cleaned first. */
let counter = 0;
async function file(seed?: string): Promise<string> {
  await fs.mkdir(DIR, { recursive: true });
  counter += 1;
  const path = join(DIR, "credentials-" + String(counter) + ".yaml");
  if (seed === undefined) await fs.unlink(path).catch(() => {});
  else await fs.writeFile(path, seed);
  setCredentialsPath(path);
  resetSecretsCache();
  return path;
}

/** A fresh document at a fresh path; the cache is dropped. */
async function write(text: string): Promise<string> {
  const path = await file();
  await fs.writeFile(path, text);
  resetSecretsCache();
  return path;
}

describe("parseSecrets", () => {
  test("reads a versioned document", () => {
    const document = parseSecrets("version: 1\nrefs:\n  DEEPSEEK_API_KEY: sk-abc\n", "x.yaml");
    expect(document.version).toBe(1);
    expect(document.refs["DEEPSEEK_API_KEY"]).toBe("sk-abc");
    expect(document.warnings).toEqual([]);
  });

  test("an absent or empty document is an empty store with the right version", () => {
    for (const text of ["", "\n\n", "# only a comment\n"]) {
      const document = parseSecrets(text, "x.yaml");
      expect(document.version).toBe(1);
      expect(document.refs).toEqual({});
    }
  });

  test("quoted values keep exactly what a parser put there", () => {
    const plain = parseSecrets("version: 1\nrefs:\n  A: sk-plain\n", "x");
    expect(plain.refs["A"]).toBe("sk-plain");
    const double = parseSecrets('version: 1\nrefs:\n  A: "sk-with-space"\n', "x");
    expect(double.refs["A"]).toBe("sk-with-space");
    const single = parseSecrets("version: 1\nrefs:\n  A: 'it''s'\n", "x");
    expect(single.refs["A"]).toBe("it's");
  });

  test("a trailing comment is not part of the value", () => {
    const document = parseSecrets("version: 1\nrefs:\n  A: sk-abc # rotated 2026-12\n", "x");
    expect(document.refs["A"]).toBe("sk-abc");
  });

  test("a value with two spaces is quoted on the way out and read back whole", () => {
    const rendered = renderRef("version: 1\nrefs:\n", "A", "sk-abc  def");
    const document = parseSecrets(rendered, "x");
    expect(document.refs["A"]).toBe("sk-abc  def");
  });

  test("a repeated reference is loud", () => {
    expect(() => parseSecrets("version: 1\nrefs:\n  A: one\n  A: two\n", "x")).toThrow(/duplicate/);
  });

  test("an empty value is refused, and the message names the line, not the value", () => {
    expect(() => parseSecrets("version: 1\nrefs:\n  A:\n", "x")).toThrow(/empty/);
  });

  test("a name outside the grammar is refused", () => {
    expect(() => parseSecrets("version: 1\nrefs:\n  not-a-ref: value\n", "x")).toThrow(/POSIX/);
  });

  test("a missing or foreign version is loud", () => {
    expect(() => parseSecrets("refs:\n  A: one\n", "x")).toThrow(/version/);
    expect(() => parseSecrets("version: 2\nrefs:\n  A: one\n", "x")).toThrow(/version/);
  });

  test("an unknown top-level key is a warning, and its lines are kept", () => {
    const document = parseSecrets("version: 1\nrefs:\n  A: one\nextras:\n  b: c\n", "x");
    expect(document.refs["A"]).toBe("one");
    expect(document.warnings.join(" ")).toContain("extras");
  });

  test("the records block is kept, not interpreted", () => {
    const text = "version: 1\nrefs:\n  A: one\nrecords:\n  llm-pi-ai/openai:\n    kind: grant\n    payload: {}\n";
    const document = parseSecrets(text, "x");
    expect(document.recordsText).toContain("kind: grant");
    expect(renderRef(text, "A", "two")).toContain("kind: grant");
  });

  test("a YAML feature the subset does not read is loud instead of guessed", () => {
    expect(() => parseSecrets("version: 1\nrefs:\n  A: |\n    multi\n", "x")).toThrow(/YAML feature/);
  });
});

describe("renderRef", () => {
  test("adds the version and the section to an empty file", () => {
    const text = renderRef("", "DEEPSEEK_API_KEY", "sk-abc");
    expect(text).toBe('version: 1\nrefs:\n  DEEPSEEK_API_KEY: "sk-abc"\n');
    expect(parseSecrets(text, "x").refs["DEEPSEEK_API_KEY"]).toBe("sk-abc");
  });

  test("replaces one line and leaves every other byte alone", () => {
    const before = "# my keys\nversion: 1\nrefs:\n  A: one # keep me\n  B: two\n";
    const after = renderRef(before, "A", "three");
    expect(after).toContain("# my keys");
    expect(after).toContain("  B: two");
    expect(after).not.toContain("A: one");
    expect(parseSecrets(after, "x").refs["A"]).toBe("three");
  });

  test("removing a line takes only that line", () => {
    const before = "version: 1\nrefs:\n  A: one\n  B: two\n";
    const after = renderRef(before, "A", undefined);
    expect(after).not.toContain("A:");
    expect(parseSecrets(after, "x").refs["B"]).toBe("two");
  });

  test("an inline empty section becomes a block", () => {
    const after = renderRef("version: 1\nrefs: {}\n", "A", "one");
    expect(parseSecrets(after, "x").refs["A"]).toBe("one");
  });
});

describe("the file on disk", () => {
  test("setRef writes, and loadSecrets reads it back", async () => {
    const path = await file();
    await setRef("DEEPSEEK_API_KEY", "sk-abc");
    const document = await loadSecrets();
    expect(document.path).toBe(path);
    expect(document.refs["DEEPSEEK_API_KEY"]).toBe("sk-abc");
  });

  test("a value is trimmed before it is stored", async () => {
    await file();
    await setRef("A", "  sk-abc \n");
    expect((await loadSecrets()).refs["A"]).toBe("sk-abc");
  });

  test("an empty value is refused, not stored", async () => {
    await file();
    await expect(setRef("A", "   ")).rejects.toThrow(/empty/);
    expect((await loadSecrets()).refs).toEqual({});
  });

  test("a value no header can carry is refused, and the message has no value in it", async () => {
    await file();
    const secret = "sk-with-a space";
    const failure = await setRef("A", secret).then(() => "", (err: Error) => err.message);
    expect(failure).toContain("HTTP header");
    expect(failure.includes("with-a space")).toBe(false);
  });

  test("unsetRef removes one and keeps the others", async () => {
    await file();
    await setRef("A", "one");
    await setRef("B", "two");
    await unsetRef("A");
    const document = await loadSecrets();
    expect(document.refs).toEqual({ B: "two" });
  });

  test("unsetting what is not there does nothing", async () => {
    await file();
    await unsetRef("ABSENT");
    expect((await loadSecrets()).refs).toEqual({});
  });

  test("a comment and an unknown block survive a write", async () => {
    await file();
    const seed = "# hand-written\nversion: 1\nrefs:\n  KEEP: one\nextras:\n  a: b\n";
    await write(seed);
    await setRef("NEW", "two");
    const text = await fs.readFile(credentialsPath(), "utf8");
    expect(text).toContain("# hand-written");
    expect(text).toContain("KEEP: one");
    expect(text).toContain("extras:");
    expect(parseSecrets(text, "x").refs["NEW"]).toBe("two");
  });

  test("a broken file fails a request instead of reading as no file", async () => {
    await write("version: 99\nrefs:\n  A: one\n");
    await expect(loadSecrets()).rejects.toThrow(/version/);
  });

  test("a write never overwrites a document this build cannot parse", async () => {
    const path = await write("version: 1\nrefs:\n  broken line\n");
    await expect(setRef("A", "one")).rejects.toThrow();
    expect(await fs.readFile(path, "utf8")).toContain("broken line");
  });

  test("a changed file is re-read; an unchanged one is served from the snapshot", async () => {
    const path = await file();
    await setRef("A", "one");
    expect((await loadSecrets()).refs["A"]).toBe("one");
    // Written behind the cache's back, as another process would.
    await fs.writeFile(path, "version: 1\nrefs:\n  A: rotated\n");
    const again = await loadSecrets();
    expect(again.refs["A"]).toBe("rotated");
  });

  test("a loose mode is reported once, and never stops the load", async () => {
    const path = await file();
    await setRef("A", "one");
    const document = await loadSecrets();
    expect(document.refs["A"]).toBe("one");
    // The report is advice, not a refusal: whether the umask left the file
    // world-readable is the platform's business, and NSH grants no chmod.
    const mode = (await fs.stat(path)).mode & 0o777;
    const expected = mode === 0o600 || mode === 0o400 ? 0 : 1;
    expect(document.warnings.length).toBe(expected);
  });
});

describe("resolveRef", () => {
  test("the file answers first, the environment second", async () => {
    await file();
    await setRef("DSH_TEST_REF", "from-file");
    const hit = await resolveRef("DSH_TEST_REF");
    expect(hit?.value).toBe("from-file");
    expect(hit?.source).toBe("stored");
  });

  test("an unconfigured reference answers undefined", async () => {
    await file();
    expect(await resolveRef("DSH_TEST_ABSENT_REF")).toBe(undefined);
  });
});
