/**
 * The session facade: where sessions live and the record-level operations a
 * host uses. The event log, its projections and the file format are
 * `session-log.ts` and `session-store.ts`; this module only picks the
 * directory, caches the store, and keeps the record API that hosts already use.
 *
 * Every function is async and lets its errors out. A host with no data root and
 * no configured directory gets the memory store, which is what `nsh test` and
 * the web target get.
 */

import { join } from "path";
import { config } from "./config";
import { dataDirectory, sessionDir } from "./paths";
import { createFileStore, createMemoryStore } from "./session-store";
import type { SessionLogStore, StoredSession } from "./session-store";
import type { SessionEvent, SessionEventInput, SessionRecord, SessionSummary } from "./session-log";

export { createFileStore, createMemoryStore } from "./session-store";
export type { SessionLogStore, SessionStore, StoredSession } from "./session-store";
export { titleFor } from "./session-log";
export type {
  SessionEvent,
  SessionEventInput,
  SessionHeader,
  SessionRecord,
  SessionStats,
  SessionSummary,
  SessionView,
} from "./session-log";

/** A fresh session id. */
export function newSessionId(): string {
  return crypto.randomUUID();
}

/**
 * Where sessions go when the config names no directory: the configured one
 * (`config.sessionDir`, so `DSH_SESSION_DIR` or the host's prefix), else the
 * host's data root, else what `paths.sessionDir()` says — and "" only when even
 * that is unknown, which keeps the sessions in memory.
 *
 * The data root has to come first: checking the path fallback first is how the
 * app used to hide its own `.sessions/` inside a host's source tree.
 */
function defaultDir(): string {
  const configured = config.sessionDir.trim();
  if (configured.length > 0) return configured;
  const data = dataDirectory();
  if (data.length > 0) return join(data, "assistant", "sessions");
  try {
    return sessionDir().trim();
  } catch {
    return "";
  }
}

/** The store for a directory: files when it is set, memory when it is empty. */
export function createSessionStore(dir?: string): SessionLogStore {
  const root = (dir ?? defaultDir()).trim();
  return root === "" ? createMemoryStore() : createFileStore(root);
}

const memory = createMemoryStore();
let cached: SessionLogStore = memory;
let cachedDir = "";

/** The app's store, following the configured directory as it is now. */
export function store(): SessionLogStore {
  const dir = defaultDir();
  if (cachedDir === dir) return cached;
  cached = createSessionStore(dir);
  cachedDir = dir;
  return cached;
}

/** Writes one session with the app's store, appending only what is new. */
export async function save(session: SessionRecord): Promise<void> {
  await store().save(session);
}

/** Reads one session by id, or null when it is gone. */
export async function load(id: string): Promise<SessionRecord | null> {
  return store().load(id);
}

/** Opens the log behind one session: header, events and the derived view. */
export async function openSession(id: string): Promise<StoredSession | null> {
  return store().open(id);
}

/** Appends events to a session with the app's store. */
export async function append(id: string, inputs: readonly SessionEventInput[]): Promise<SessionEvent[]> {
  return store().append(id, inputs);
}

/** The saved sessions, newest first. */
export async function list(): Promise<SessionSummary[]> {
  return store().list();
}

/** The newest saved session, or null when there is none. */
export async function latest(): Promise<SessionRecord | null> {
  return store().latest();
}
