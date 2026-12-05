/**
 * A thin file-system interface: the eight operations the tools use.
 *
 * Why it exists: `nsh test` is a headless engine with no file system (not even
 * /tmp, unless nsh.json grants it), so tools that import `fs/promises` can only
 * be tested on a real machine, in a real directory. This module keeps "how a
 * tool touches files" down to eight methods:
 *
 * - `realFs` is `fs/promises` itself, so behaviour without an injection is
 *   exactly what it was;
 * - `createMemoryFs` is a Map, and runs in the headless engine.
 *
 * Tools never import a concrete fs: they take `ctx.fs` (see `fsOf`).
 */

import real from "fs/promises";

/** The part of `fs.stat`'s result the tools read. */
export interface StatLike {
  isDirectory(): boolean;
  isFile(): boolean;
  /** Size in bytes. */
  size: number;
}

/** The part of a `readdir({ withFileTypes: true })` entry the tools read. */
export interface DirentLike {
  name: string;
  isDirectory(): boolean;
}

/** Every file operation a tool needs. */
export interface FsLike {
  readFile(path: string, encoding: "utf8"): Promise<string>;
  writeFile(path: string, data: string): Promise<void>;
  readdir(path: string): Promise<DirentLike[]>;
  stat(path: string): Promise<StatLike>;
  mkdir(path: string, options?: { recursive?: boolean }): Promise<void>;
  exists(path: string): Promise<boolean>;
  rename(from: string, to: string): Promise<void>;
  unlink(path: string): Promise<void>;
}

/** The real one: `fs/promises`, with permissions still held by nsh.json's capabilities.fs. */
export const realFs: FsLike = {
  readFile(path, encoding) {
    return real.readFile(path, { encoding });
  },
  writeFile(path, data) {
    return real.writeFile(path, data);
  },
  async readdir(path) {
    const entries = await real.readdir(path, { withFileTypes: true });
    // Kept as a function, not a boolean: a symlink to a directory still asks the
    // runtime, exactly as the dirent did before.
    return entries.map((entry) => ({ name: entry.name, isDirectory: () => entry.isDirectory() }));
  },
  async stat(path) {
    const info = await real.stat(path);
    return { isDirectory: () => info.isDirectory(), isFile: () => info.isFile(), size: info.size };
  },
  async mkdir(path, options) {
    await real.mkdir(path, { recursive: options?.recursive === true });
  },
  exists(path) {
    return real.exists(path);
  },
  rename(from, to) {
    return real.rename(from, to);
  },
  unlink(path) {
    return real.unlink(path);
  },
};

/** Normalizes a path: drops empty and `.` parts, folds `..`, no symlinks resolved. */
export function cleanPath(path: string): string {
  const absolute = path.startsWith("/");
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (part.length === 0 || part === ".") continue;
    if (part === "..") {
      if (parts.length > 0 && parts[parts.length - 1] !== "..") parts.pop();
      else if (!absolute) parts.push("..");
      continue;
    }
    parts.push(part);
  }
  return (absolute ? "/" : "") + parts.join("/");
}

/** The parent directory of `path`, normalized. */
export function parentOf(path: string): string {
  const clean = cleanPath(path);
  const at = clean.lastIndexOf("/");
  return at <= 0 ? "/" : clean.slice(0, at);
}

/** What a memory fs remembers about one path. */
interface MemoryEntry {
  kind: "file" | "dir";
  size: number;
}

/**
 * An in-memory file system: for tests. No permissions, nothing written to disk;
 * `seed` preloads files.
 */
export function createMemoryFs(seed: Record<string, string> = {}): FsLike & { files: Map<string, string> } {
  const files = new Map<string, string>();
  const dirs = new Set<string>(["/"]);
  const touchDirs = (path: string): void => {
    let dir = parentOf(path);
    for (;;) {
      dirs.add(dir);
      if (dir === "/") break;
      dir = parentOf(dir);
    }
  };
  for (const [path, text] of Object.entries(seed)) {
    const clean = cleanPath(path);
    files.set(clean, text);
    touchDirs(clean);
  }
  const entryOf = (path: string): MemoryEntry | null => {
    const clean = cleanPath(path);
    if (files.has(clean)) return { kind: "file", size: new TextEncoder().encode(files.get(clean) as string).length };
    if (dirs.has(clean)) return { kind: "dir", size: 0 };
    return null;
  };
  return {
    files,
    async readFile(path) {
      const clean = cleanPath(path);
      const text = files.get(clean);
      if (text === undefined) throw Object.assign(new Error("ENOENT: no such file: " + path), { code: "ENOENT" });
      return text;
    },
    async writeFile(path, data) {
      const clean = cleanPath(path);
      if (!dirs.has(parentOf(clean))) {
        throw Object.assign(new Error("ENOENT: no such directory: " + parentOf(clean)), { code: "ENOENT" });
      }
      files.set(clean, data);
    },
    async readdir(path) {
      const clean = cleanPath(path).replace(/\/$/, "");
      if (!dirs.has(clean === "" ? "/" : clean)) {
        throw Object.assign(new Error("ENOENT: no such directory: " + path), { code: "ENOENT" });
      }
      // "" means the root, and "/" is the prefix every absolute path starts with.
      const base = clean === "" ? "/" : clean + "/";
      const found = new Map<string, DirentLike>();
      for (const key of files.keys()) {
        if (!key.startsWith(base)) continue;
        const rest = key.slice(base.length);
        const cut = rest.indexOf("/");
        const name = cut < 0 ? rest : rest.slice(0, cut);
        if (name.length === 0) continue;
        found.set(name, { name, isDirectory: () => cut >= 0 });
      }
      for (const key of dirs) {
        if (key === "/" || !key.startsWith(base)) continue;
        const rest = key.slice(base.length);
        if (rest.length === 0) continue;
        const name = rest.split("/")[0];
        if (name.length === 0) continue;
        found.set(name, { name, isDirectory: () => true });
      }
      return [...found.values()];
    },
    async stat(path) {
      const entry = entryOf(path);
      if (entry === null) throw Object.assign(new Error("ENOENT: no such file: " + path), { code: "ENOENT" });
      return { isDirectory: () => entry.kind === "dir", isFile: () => entry.kind === "file", size: entry.size };
    },
    async mkdir(path) {
      const clean = cleanPath(path);
      dirs.add(clean);
      touchDirs(clean + "/x");
    },
    async exists(path) {
      return entryOf(path) !== null;
    },
    async rename(from, to) {
      const text = files.get(cleanPath(from));
      if (text === undefined) throw Object.assign(new Error("ENOENT: no such file: " + from), { code: "ENOENT" });
      const target = cleanPath(to);
      files.delete(cleanPath(from));
      files.set(target, text);
      touchDirs(target);
    },
    async unlink(path) {
      files.delete(cleanPath(path));
    },
  };
}
