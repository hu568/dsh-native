/** Where the app lives, and where its sessions go. */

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

/** The app's directory, the one its code was built from. */
export function appRoot(): string {
  const here = modulePath(import.meta.url);
  if (here.startsWith("/")) return resolve(dirname(here), "..");
  // No path in this build: fall back to where the process was started.
  const cwd = process.env.DSH_WORKDIR;
  return typeof cwd === "string" && cwd.length > 0 ? cwd : ".";
}

/** The directory the tools work in: `DSH_WORKDIR`, else the app's own. */
export function workdir(): string {
  const explicit = process.env.DSH_WORKDIR;
  if (typeof explicit === "string" && explicit.length > 0) return explicit;
  return appRoot();
}

/** The session directory: `DSH_SESSION_DIR`, else `<app>/.sessions`. */
export function sessionDir(): string {
  if (config.sessionDir.length > 0) return config.sessionDir;
  return join(appRoot(), ".sessions");
}
