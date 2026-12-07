import { describe, expect, test } from "nsh/test";
import fs from "fs/promises";
import { join } from "path";
import { applyEnv } from "../src/config";
import { appRoot, dataDirectory, sessionDir, setDataRoot, workdir } from "../src/paths";
import { createSessionStore, newSessionId } from "../src/session";

const DATA_ROOT = "/home/someone/.local/share/dev.nsh.dshnative";

/** Puts the app back to a bare environment: no data root, no configured directories. */
function bare(): void {
  setDataRoot(null);
  applyEnv({ DSH_WORKDIR: "", DSH_SESSION_DIR: "" });
}

describe("workdir", () => {
  test("follows the host's data root, one level up", () => {
    setDataRoot(DATA_ROOT);
    applyEnv({ DSH_WORKDIR: "" });
    expect(workdir()).toBe("/home/someone/.local/share");
    bare();
  });

  test("prefers DSH_WORKDIR over the data root", () => {
    setDataRoot(DATA_ROOT);
    applyEnv({ DSH_WORKDIR: "/work" });
    expect(workdir()).toBe("/work");
    bare();
  });

  test("falls back to the app's own directory when there is neither", () => {
    bare();
    expect(dataDirectory()).toBe("");
    const app = appRoot();
    expect(app.length).toBeGreaterThan(0);
    expect(workdir()).toBe(app);
  });
});

describe("sessionDir", () => {
  test("follows the host's data root", () => {
    setDataRoot(DATA_ROOT);
    applyEnv({ DSH_SESSION_DIR: "" });
    expect(sessionDir()).toBe(join(DATA_ROOT, "assistant", "sessions"));
    bare();
  });

  test("prefers DSH_SESSION_DIR", () => {
    setDataRoot(DATA_ROOT);
    applyEnv({ DSH_SESSION_DIR: "/sessions" });
    expect(sessionDir()).toBe("/sessions");
    bare();
  });

  test("falls back to the app's own folder when there is no data root", () => {
    bare();
    expect(sessionDir()).toBe(join(appRoot(), ".sessions"));
  });
});

describe("the session store's default directory", () => {
  test("a host's data root wins", () => {
    setDataRoot(DATA_ROOT);
    applyEnv({ DSH_SESSION_DIR: "" });
    expect(createSessionStore().dir).toBe(join(DATA_ROOT, "assistant", "sessions"));
    bare();
  });

  test("a configured directory wins over the data root", () => {
    setDataRoot(DATA_ROOT);
    applyEnv({ DSH_SESSION_DIR: "/sessions" });
    expect(createSessionStore().dir).toBe("/sessions");
    bare();
  });

  test("with no data root it is the app's own .sessions", () => {
    bare();
    expect(createSessionStore().dir).toBe(join(appRoot(), ".sessions"));
  });

  test("an empty directory means memory only", () => {
    expect(createSessionStore("").dir).toBe("");
  });
});

describe("a host's data root really receives the sessions", () => {
  test("saves under <data root>/assistant/sessions, not in the app's tree", async () => {
    // A directory of its own: the store is now several files per session, and a
    // leftover from an older run must not look like a second append.
    const root = join(appRoot(), ".nsh", "tmp-paths", newSessionId());
    const data = join(root, "dev.nsh.dshnative");
    const sessions = join(data, "assistant", "sessions");
    setDataRoot(data);
    applyEnv({ DSH_SESSION_DIR: "" });
    const store = createSessionStore();
    const session = {
      id: "abc",
      title: "hi",
      createdAt: 1,
      updatedAt: 1,
      messages: [{ role: "user" as const, content: "hi" }],
    };
    await store.save(session);
    // v1 layout: one directory per session, an atomically replaced header, and
    // immutable JSONL segments under log/.
    expect(await fs.exists(join(sessions, "abc", "header.json"))).toBe(true);
    const logDir = join(sessions, "abc", "log");
    expect(await fs.readdir(logDir)).toContain("00000000.jsonl");
    expect((await store.load("abc"))?.title).toBe("hi");
    bare();
    for (const name of await fs.readdir(logDir)) await fs.unlink(join(logDir, name));
    await fs.rmdir(logDir);
    await fs.unlink(join(sessions, "abc", "header.json"));
    await fs.rmdir(join(sessions, "abc"));
    await fs.rmdir(sessions);
    await fs.rmdir(join(data, "assistant"));
    await fs.rmdir(data);
    await fs.rmdir(root);
  });
});
