/**
 * Where the app lives, and where its files go.
 *
 * A host sets a data root (`process.dataDir`); the app follows it, so a copy
 * dropped into another nsh app writes into that app's data directory instead of
 * its source tree. Without a data root (the web target, and `nsh test`) the app
 * falls back to its own directory, and sessions then to memory only.
 */

import { dirname, join, resolve } from "path";
import process from "process";
import { config } from "./config";

/** `import.meta.url` as a native path: `file:` and `asset:` URLs decoded, a path left as it is. */
export function modulePath(url: string): string {
  const bare = url.replace(/^file:\/\//, "").replace(/^asset:\/?\/?/, "/");
  try {
    return decodeURIComponent(bare);
  } catch {
    return bare;
  }
}

/**
 * The app's directory, the one its code was built from; "" when this build has
 * no path of its own — a bundler's synthetic root resolves to the filesystem
 * root, and "/" is nobody's app directory.
 */
export function appRoot(): string {
  try {
    const here = modulePath(import.meta.url);
    if (here.startsWith("/")) {
      const root = resolve(dirname(here), "..");
      if (root !== "/") return root;
    }
  } catch {
    // A build without `import.meta.url`: there is no app directory to speak of.
  }
  return "";
}

/** A data root pinned by a test (or by a host that grants no `process`); null asks `process`. */
let pinnedDataRoot: string | null = null;

/** Pins the host's data root; `null` goes back to reading `process.dataDir`. */
export function setDataRoot(dir: string | null): void {
  pinnedDataRoot = dir;
}

/** The host's data root, or "" when it has none (the web target, `nsh test`). */
export function dataDirectory(): string {
  if (pinnedDataRoot !== null) return pinnedDataRoot.trim();
  try {
    const dir = process.dataDir;
    return typeof dir === "string" ? dir.trim() : "";
  } catch {
    return "";
  }
}

/**
 * The directory the tools work in: the configured one (`DSH_WORKDIR`, or the
 * host's prefix), else the parent of the host's data root (`~/.local/share`),
 * else the app's own, else `/`.
 */
export function workdir(): string {
  const configured = config.workdir.trim();
  if (configured.length > 0) return configured;
  const data = dataDirectory();
  if (data.length > 0) return dirname(data);
  const app = appRoot();
  return app.length > 0 ? app : "/";
}

/**
 * The session directory: the configured one (`DSH_SESSION_DIR`), else
 * `<data root>/assistant/sessions`, else `<app>/.sessions`, else "" — which
 * keeps sessions in memory only. Never a guess at somebody else's directory.
 */
export function sessionDir(): string {
  const configured = config.sessionDir.trim();
  if (configured.length > 0) return configured;
  const data = dataDirectory();
  if (data.length > 0) return join(data, "assistant", "sessions");
  const app = appRoot();
  return app.length > 0 ? join(app, ".sessions") : "";
}
