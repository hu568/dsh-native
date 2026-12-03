/**
 * Session storage: one JSON file per session, rewritten whole and renamed into
 * place (there is no lock and no append guarantee). Every function is async and
 * lets its errors out; an empty `sessionDir` keeps sessions in memory only.
 */

import fs from "fs/promises";
import { join } from "path";
import { config } from "./config";
import type { Message } from "./model";
import { sessionDir } from "./paths";

/** One saved conversation. */
export interface SessionRecord {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: Message[];
}

/** What a session list shows, without reading a whole conversation. */
export interface SessionSummary {
  id: string;
  title: string;
  updatedAt: number;
}

/** The four operations the UI needs; a file store and a memory store both give them. */
export interface SessionStore {
  /** Where the sessions live; empty for a memory store. */
  readonly dir: string;
  save(session: SessionRecord): Promise<void>;
  load(id: string): Promise<SessionRecord | null>;
  list(): Promise<SessionSummary[]>;
  latest(): Promise<SessionRecord | null>;
}

const SUFFIX = ".json";
const TMP_SUFFIX = ".json.tmp";
const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

/** A fresh session id. */
export function newSessionId(): string {
  return crypto.randomUUID();
}

/** A title for a conversation: its first words, one line. */
export function titleFor(messages: Message[]): string {
  for (const message of messages) {
    if (message.role !== "user") continue;
    const line = message.content.split("\n").map((part) => part.trim()).find((part) => part.length > 0);
    if (line !== undefined) return line.length > 60 ? line.slice(0, 60) + "…" : line;
  }
  return "新会话";
}

/** Throws on an id a file name cannot hold. */
function checkId(id: string): string {
  if (!ID_PATTERN.test(id)) throw new Error("invalid session id: " + id);
  return id;
}

/** Reads a stored record, rejecting anything that is not one. */
function toRecord(value: unknown, source: string): SessionRecord {
  if (typeof value !== "object" || value === null) throw new TypeError("not a session: " + source);
  const raw = value as Record<string, unknown>;
  const { id, title, createdAt, updatedAt, messages } = raw;
  if (typeof id !== "string" || typeof title !== "string") throw new TypeError("not a session: " + source);
  if (typeof createdAt !== "number" || typeof updatedAt !== "number") {
    throw new TypeError("not a session: " + source);
  }
  if (!Array.isArray(messages)) throw new TypeError("not a session: " + source);
  const copy: Message[] = [];
  for (const entry of messages as unknown[]) {
    if (typeof entry !== "object" || entry === null) throw new TypeError("bad message in " + source);
    const message = entry as Record<string, unknown>;
    if (typeof message.role !== "string" || typeof message.content !== "string") {
      throw new TypeError("bad message in " + source);
    }
    copy.push(message as unknown as Message);
  }
  return { id, title, createdAt, updatedAt, messages: copy };
}

/** A conversation as a fresh object, so callers cannot alias stored state. */
function clone(session: SessionRecord): SessionRecord {
  return JSON.parse(JSON.stringify(session)) as SessionRecord;
}

/** Sessions as files under `dir`, one `<id>.json` each. */
export function createFileStore(dir: string): SessionStore {
  const pathOf = (id: string): string => join(dir, checkId(id) + SUFFIX);

  const read = async (file: string): Promise<SessionRecord> => {
    const text = await fs.readFile(file, "utf8");
    return toRecord(JSON.parse(text) as unknown, file);
  };

  const list = async (): Promise<SessionSummary[]> => {
    if (!(await fs.exists(dir))) return [];
    const names = await fs.readdir(dir);
    const summaries: SessionSummary[] = [];
    for (const name of names) {
      if (!name.endsWith(SUFFIX) || name.endsWith(TMP_SUFFIX)) continue;
      const file = join(dir, name);
      const record = await read(file);
      summaries.push({ id: record.id, title: record.title, updatedAt: record.updatedAt });
    }
    summaries.sort((a, b) => b.updatedAt - a.updatedAt);
    return summaries;
  };

  return {
    dir,
    async save(session: SessionRecord): Promise<void> {
      await fs.mkdir(dir, { recursive: true });
      const target = pathOf(session.id);
      const tmp = join(dir, checkId(session.id) + TMP_SUFFIX);
      await fs.writeFile(tmp, JSON.stringify(session, null, 2));
      try {
        await fs.rename(tmp, target);
      } catch (first) {
        // A platform whose rename refuses to replace a file: drop the old one first.
        if (!(await fs.exists(target))) throw first;
        await fs.unlink(target);
        await fs.rename(tmp, target);
      }
    },
    async load(id: string): Promise<SessionRecord | null> {
      const file = pathOf(id);
      if (!(await fs.exists(file))) return null;
      return read(file);
    },
    list,
    async latest(): Promise<SessionRecord | null> {
      const summaries = await list();
      const newest = summaries[0];
      if (newest === undefined) return null;
      return read(pathOf(newest.id));
    },
  };
}

/** Sessions that live as long as the app runs. */
export function createMemoryStore(): SessionStore {
  const records = new Map<string, SessionRecord>();
  const list = async (): Promise<SessionSummary[]> => {
    const summaries: SessionSummary[] = [];
    for (const record of records.values()) {
      summaries.push({ id: record.id, title: record.title, updatedAt: record.updatedAt });
    }
    summaries.sort((a, b) => b.updatedAt - a.updatedAt);
    return summaries;
  };
  return {
    dir: "",
    async save(session: SessionRecord): Promise<void> {
      records.set(session.id, clone(session));
    },
    async load(id: string): Promise<SessionRecord | null> {
      const record = records.get(id);
      return record === undefined ? null : clone(record);
    },
    list,
    async latest(): Promise<SessionRecord | null> {
      const summaries = await list();
      const newest = summaries[0];
      if (newest === undefined) return null;
      return clone(records.get(newest.id) as SessionRecord);
    },
  };
}

/** The app's data directory, or "" on a host that has none. */
function dataDirectory(): string {
  try {
    const dir = process.dataDir;
    return typeof dir === "string" ? dir.trim() : "";
  } catch {
    return "";
  }
}

/**
 * Where sessions go when the config names no directory: the app's own, unless
 * the host resolves the app to the filesystem root (it does in a test bundle),
 * where nothing may be written; then under the home directory.
 */
function defaultDir(): string {
  const configured = config.sessionDir.trim();
  if (configured.length > 0) return configured;
  let fromPaths = "";
  try {
    fromPaths = sessionDir().trim();
  } catch {
    fromPaths = "";
  }
  if (fromPaths.length > 0 && fromPaths !== "/" && !fromPaths.startsWith("/.")) return fromPaths;
  const data = dataDirectory();
  return data.length === 0 ? "" : join(data, "sessions");
}

/** The store for a directory: files when it is set, memory when it is empty. */
export function createSessionStore(dir?: string): SessionStore {
  const root = (dir ?? defaultDir()).trim();
  return root === "" ? createMemoryStore() : createFileStore(root);
}

const memory = createMemoryStore();
let cached: SessionStore = memory;
let cachedDir = "";

/** The app's store, following the configured directory as it is now. */
export function store(): SessionStore {
  const dir = defaultDir();
  if (cachedDir === dir) return cached;
  cached = createSessionStore(dir);
  cachedDir = dir;
  return cached;
}

/** Writes one session with the app's store. */
export async function save(session: SessionRecord): Promise<void> {
  await store().save(session);
}

/** Reads one session by id, or null when it is gone. */
export async function load(id: string): Promise<SessionRecord | null> {
  return store().load(id);
}

/** The saved sessions, newest first. */
export async function list(): Promise<SessionSummary[]> {
  return store().list();
}

/** The newest saved session, or null when there is none. */
export async function latest(): Promise<SessionRecord | null> {
  return store().latest();
}
