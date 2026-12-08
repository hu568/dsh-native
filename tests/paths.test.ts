import { describe, expect, test } from "nsh/test";
import fs from "fs/promises";
import { join } from "path";
import { applyEnv } from "../src/config";
import { appRoot, appRootOf, dataDirectory, homeDirectory, isDriveRoot, sessionDir, setDataRoot, workdir } from "../src/paths";
import { createSessionStore, newSessionId } from "../src/session";

const DATA_ROOT = "/home/someone/.local/share/dev.nsh.dshnative";

/** Puts the app back to a bare environment: no data root, no configured directories. */
function bare(): void {
  setDataRoot(null);
  applyEnv({ DSH_WORKDIR: "", DSH_SESSION_DIR: "" });
}

describe("appRoot", () => {
  test("reads both shapes a bundled module arrives in", () => {
    // nsh hands a source module a bare Windows path; a bundled one keeps its URL.
    // Both must land on the drive's own app directory — backslashes, because
    // path.resolve is the platform's own and this suite runs on Windows too.
    expect(appRootOf("d:/app/src/x.ts")).toBe(join("d:", "app"));
    // The app root is the directory one level above the module's own: a bundled
    // App.tsx at "D:/app/App.tsx" makes "D:/" the parent, which is a drive root
    // and therefore "" (see the case below). A module inside "src/" of a
    // differently named folder answers the folder.
    expect(appRootOf("file:///D:/work/app/src/App.tsx")).toBe(join("D:", "work", "app"));
    expect(appRootOf("asset:/src/paths.ts")).toBe("");
  });

  test("a root-relative module has no app directory of its own", () => {
    // The measured Windows failure: with App.tsx at the app's root and
    // src/paths.ts under it, nsh reports "/src/paths.ts"; resolve(dirname, "..")
    // is "D:" on Windows — a drive-relative root, not "/" — and the old guard
    // only rejected "/". sessionDir() became "D:\.sessions" and every write was
    // refused.
    expect(appRootOf("/src/paths.ts")).toBe("");
    expect(appRootOf("/App.tsx")).toBe("");
    expect(appRootOf("")).toBe("");
  });

  test("a drive root is not an app directory either", () => {
    // "/D:/App.tsx" resolves to "D:/" — the drive's root, which is nobody's app
    // directory — so the answer is "" and the next fallback takes over.
    expect(appRootOf("/D:/App.tsx")).toBe("");
    expect(isDriveRoot("D:/")).toBe(true);
    expect(isDriveRoot("D:")).toBe(true);
    expect(isDriveRoot("D:/app")).toBe(false);
    expect(isDriveRoot("/")).toBe(false);
  });

  test("the app this suite runs in has a real directory", () => {
    const app = appRoot();
    expect(app.length).toBeGreaterThan(0);
    expect(app).not.toBe("/");
    expect(isDriveRoot(app)).toBe(false);
  });
});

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

  test("never answers a root when the data root sits directly on one", () => {
    // A host whose data root is "D:\.dsh" has a drive root one level up: not a
    // directory anyone can work in, so the chain moves on to the app instead.
    setDataRoot("D:/.dsh");
    applyEnv({ DSH_WORKDIR: "" });
    const dir = workdir();
    expect(dir).not.toBe("/");
    expect(isDriveRoot(dir)).toBe(false);
    bare();
  });

  test("the last resort is the user's home, never the filesystem root", () => {
    // On a host with no data root, no app directory and no home there is
    // nothing to answer; "" tells the caller to fall back to its own process
    // directory. The one answer this case pins: "/" is never it.
    bare();
    expect(workdir()).not.toBe("/");
  });

  test("the home directory comes from the environment the host granted", () => {
    // nsh's os.homedir() throws unless capabilities.homeDir is granted; the
    // environment names are ordinary granted variables, so they are what the
    // fallback chain reads. "" is a legal answer (a host that grants none).
    const home = homeDirectory();
    expect(typeof home).toBe("string");
    expect(home.includes("\u0000")).toBe(false);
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

  test("is never a drive root's own .sessions", () => {
    // The symptom the header showed: the sessions directory advertised as
    // "D:\.sessions". Nothing directly on a bare drive root is a session
    // directory, so the app directory has to answer instead.
    bare();
    expect(isDriveRoot(sessionDir())).toBe(false);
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
