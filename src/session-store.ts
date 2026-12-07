/**
 * Session storage: one directory per session holding an atomically replaced
 * header and immutable JSONL segments, plus an in-memory store with the same
 * semantics. Events, records, folding and repair come from ./session-log; this
 * module owns only the bytes and the order they land in.
 *
 * A save appends one new `log/<firstSeq>.jsonl` and never rewrites a segment that
 * already exists, so a crash can only lose the segment being written. A damaged
 * last segment is renamed `<name>.torn` and its complete prefix is restored; a
 * damaged middle segment refuses the whole session.
 *
 * NSH's `fs/promises` has no append and no fsync (PLAN/08 §3): every write is a
 * whole-file `writeFile(tmp) + rename`, and durability across a power loss is the
 * runtime's business, not ours.
 */

import fs from "fs/promises";
import { join } from "path";
import {
  SESSION_FORMAT_VERSION,
  encodeEvent,
  foldSession,
  parseEvent,
  planRepair,
} from "./session-log";
import type {
  SessionEvent,
  SessionEventInput,
  SessionHeader,
  SessionRecord,
  SessionSummary,
  SessionView,
  Usage,
} from "./session-log";
import type { Message, ToolCall } from "./model";

/** One stored session read back whole: its header, its events, and their projection. */
export interface StoredSession {
  header: SessionHeader;
  events: SessionEvent[];
  view: SessionView;
}

/** What a host needs from session storage: the four calls of the old store. */
export interface SessionStore {
  /** Where the sessions live; empty for a memory store. */
  readonly dir: string;
  save(session: SessionRecord): Promise<void>;
  load(id: string): Promise<SessionRecord | null>;
  list(): Promise<SessionSummary[]>;
  latest(): Promise<SessionRecord | null>;
}

/** Session storage with the event-level entry points a host and repair need. */
export interface SessionLogStore extends SessionStore {
  /** The whole stored session, repaired in memory and — when it can be — on disk. */
  open(id: string): Promise<StoredSession | null>;
  /** Commit events built from validated inputs at the end of the log. */
  append(id: string, inputs: readonly SessionEventInput[]): Promise<SessionEvent[]>;
}

/** The v1 header file inside a session directory. */
const HEADER_NAME = "header.json";
/** The directory holding a session's segments. */
const LOG_DIR = "log";
/** A committed segment: its first seq, padded to eight digits, then `.jsonl`. */
const SEGMENT_NAME = /^([0-9]{8})\.jsonl$/;
/** Suffix a damaged last segment is renamed to; it no longer matches {@link SEGMENT_NAME}. */
const TORN_SUFFIX = ".torn";
/** The v0 whole-record file sitting beside the session directory. */
const LEGACY_SUFFIX = ".json";
/** A crashed v0 write; never read, never deleted. */
const LEGACY_TMP_SUFFIX = ".json.tmp";
/** The largest first seq eight digits can name. */
const MAX_SEQ = 99_999_999;
/** An id has to be a single safe path segment; the old store enforced the same shape. */
const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

/** Thrown for a log this build cannot read: wrong version, wrong shape, broken middle segment. */
function corrupt(message: string): TypeError {
  return new TypeError(message);
}

/** Whether a filesystem failure means "there is nothing there". */
function isMissing(error: unknown): boolean {
  return typeof error === "object" && error !== null
    && (error as { code?: unknown }).code === "ENOENT";
}

/** Reject an id a path cannot hold, before it reaches the filesystem. */
function assertId(id: string): void {
  if (!ID_PATTERN.test(id)) throw corrupt("invalid session id: " + JSON.stringify(id));
}

/** The canonical name of the segment that starts at `seq`. */
function segmentName(seq: number): string {
  if (!Number.isSafeInteger(seq) || seq < 0 || seq > MAX_SEQ) {
    throw new RangeError("session segment seq out of range: " + String(seq));
  }
  return String(seq).padStart(8, "0") + ".jsonl";
}

/** Detach a JSON value: what a caller passes in and what we keep never alias. */
function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** Compare two JSON values by shape; a missing property and an `undefined` one are equal. */
function same(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) return false;
  const leftArray = Array.isArray(left);
  if (leftArray !== Array.isArray(right)) return false;
  if (leftArray) {
    const a = left as readonly unknown[];
    const b = right as readonly unknown[];
    return a.length === b.length && a.every((item, index) => same(item, b[index]));
  }
  const a = left as Record<string, unknown>;
  const b = right as Record<string, unknown>;
  const keys = Object.keys(a).filter((key) => a[key] !== undefined);
  return keys.length === Object.keys(b).filter((key) => b[key] !== undefined).length
    && keys.every((key) => Object.prototype.hasOwnProperty.call(b, key) && same(a[key], b[key]));
}

/** Whether a tool result's text is the store's own failure wording (the only error signal a Message carries). */
function looksLikeError(content: string): boolean {
  return content.startsWith("Error: ");
}

/** Turn one message into the event that records it; a system message is derived per request and never stored. */
function messageInput(message: Message): SessionEventInput | undefined {
  switch (message.role) {
    case "system":
      return undefined;
    case "user":
      return { type: "user/message", data: { content: message.content } };
    case "assistant": {
      const calls = message.tool_calls;
      return {
        type: "assistant/message",
        data: calls === undefined || calls.length === 0
          ? { content: message.content }
          : { content: message.content, toolCalls: cloneJson(calls) as ToolCall[] },
      };
    }
    case "tool": {
      const toolCallId = message.tool_call_id;
      if (typeof toolCallId !== "string" || toolCallId.length === 0) {
        throw corrupt("a tool message without tool_call_id cannot be stored");
      }
      return {
        type: "tool/result",
        data: {
          toolCallId,
          content: message.content,
          ...(looksLikeError(message.content) ? { isError: true } : {}),
        },
      };
    }
    default:
      throw corrupt("unknown message role: " + JSON.stringify((message as { role?: unknown }).role));
  }
}

/** The messages a record carries, detached, with the per-request system message dropped. */
function messagesOf(record: SessionRecord): Message[] {
  const messages: Message[] = [];
  for (const message of record.messages) {
    if (message.role === "system") continue;
    messages.push(cloneJson(message));
  }
  return messages;
}

/**
 * The largest `k` for which the last `k` stored messages equal the first `k`
 * incoming ones — how much of the caller's list is history we already have.
 */
function alignSuffix(stored: readonly Message[], incoming: readonly Message[]): number {
  const most = Math.min(stored.length, incoming.length);
  for (let k = most; k > 0; k -= 1) {
    let matches = true;
    for (let index = 0; index < k; index += 1) {
      if (!same(stored[stored.length - k + index], incoming[index])) {
        matches = false;
        break;
      }
    }
    if (matches) return k;
  }
  return 0;
}

/** The not-yet-recorded part of a caller's usage total, or undefined when nothing grew. */
function usageDelta(usage: Usage | undefined, recorded: Usage): Usage | undefined {
  if (usage === undefined) return undefined;
  const promptTokens = Math.max(0, usage.promptTokens - recorded.promptTokens);
  const completionTokens = Math.max(0, usage.completionTokens - recorded.completionTokens);
  if (promptTokens === 0 && completionTokens === 0) return undefined;
  return { promptTokens, completionTokens };
}

/** Build and validate one committed event at `seq`, stamping `at` when the input has none. */
function eventAt(input: SessionEventInput, seq: number, now: number, source: string): SessionEvent {
  return parseEvent({ seq, at: input.at ?? now, type: input.type, data: input.data }, seq, source);
}

/** Build a validated run of events continuing from `baseSeq`. */
function eventsFrom(inputs: readonly SessionEventInput[], baseSeq: number, now: number): SessionEvent[] {
  return inputs.map((input, index) => eventAt(input, baseSeq + index, now, "session event input"));
}

/** The header for a write: identity fields frozen at first write, title taken from the projection. */
function headerFor(
  id: string,
  previous: SessionHeader | null,
  view: SessionView,
  createdAt: number,
  updatedAt: number,
  cwd: string | undefined,
): SessionHeader {
  const header: SessionHeader = {
    version: SESSION_FORMAT_VERSION,
    id,
    // The first write freezes the caller's createdAt; later writes keep it.
    createdAt: previous?.createdAt ?? createdAt,
    updatedAt,
    title: view.title,
  };
  const project = cwd ?? previous?.cwd;
  if (project !== undefined) header.cwd = project;
  return header;
}

/** Validate one stored header against the id it was found under. */
function toHeader(value: unknown, id: string): SessionHeader {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw corrupt('session "' + id + '": header.json is not an object');
  }
  const raw = value as Record<string, unknown>;
  if (raw.version !== SESSION_FORMAT_VERSION) {
    throw corrupt('session "' + id + '": header version ' + String(raw.version)
      + ", this build reads " + String(SESSION_FORMAT_VERSION));
  }
  if (raw.id !== id) throw corrupt('session "' + id + '": header names session ' + JSON.stringify(raw.id));
  const createdAt = raw.createdAt;
  const updatedAt = raw.updatedAt;
  if (typeof createdAt !== "number" || !Number.isSafeInteger(createdAt) || createdAt < 0) {
    throw corrupt('session "' + id + '": header createdAt is not a non-negative safe integer');
  }
  if (typeof updatedAt !== "number" || !Number.isSafeInteger(updatedAt) || updatedAt < 0) {
    throw corrupt('session "' + id + '": header updatedAt is not a non-negative safe integer');
  }
  if (typeof raw.title !== "string") throw corrupt('session "' + id + '": header title is not a string');
  const header: SessionHeader = { version: SESSION_FORMAT_VERSION, id, createdAt, updatedAt, title: raw.title };
  if (raw.cwd !== undefined) {
    if (typeof raw.cwd !== "string") throw corrupt('session "' + id + '": header cwd is not a string');
    header.cwd = raw.cwd;
  }
  return header;
}

/** The v0 record's own strict validation: the shape the old store wrote, and nothing else. */
function toLegacyRecord(value: unknown, id: string, source: string): SessionRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw corrupt("not a session: " + source);
  }
  const raw = value as Record<string, unknown>;
  if (raw.id !== id) throw corrupt('session "' + id + '": ' + source + " names " + JSON.stringify(raw.id));
  if (typeof raw.title !== "string") throw corrupt("not a session: " + source);
  if (typeof raw.createdAt !== "number" || !Number.isSafeInteger(raw.createdAt)) {
    throw corrupt("not a session: " + source);
  }
  if (typeof raw.updatedAt !== "number" || !Number.isSafeInteger(raw.updatedAt)) {
    throw corrupt("not a session: " + source);
  }
  if (!Array.isArray(raw.messages)) throw corrupt("not a session: " + source);
  const messages: Message[] = [];
  for (const entry of raw.messages) {
    if (typeof entry !== "object" || entry === null) throw corrupt("bad message in " + source);
    const message = entry as Record<string, unknown>;
    if (typeof message.role !== "string" || typeof message.content !== "string") {
      throw corrupt("bad message in " + source);
    }
    messages.push(cloneJson(message) as unknown as Message);
  }
  const record: SessionRecord = {
    id,
    title: raw.title,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
    messages,
  };
  const usage = raw.usage;
  if (usage !== undefined) {
    if (typeof usage !== "object" || usage === null) throw corrupt("not a session: " + source);
    const { promptTokens, completionTokens } = usage as Record<string, unknown>;
    if (typeof promptTokens !== "number" || typeof completionTokens !== "number") {
      throw corrupt("not a session: " + source);
    }
    record.usage = { promptTokens, completionTokens };
  }
  return record;
}

/** What one storage medium keeps per session, before repair. */
interface StoredState {
  header: SessionHeader;
  events: SessionEvent[];
}

/**
 * The bytes a store needs: read one session's committed state, enumerate the
 * heads `list()` reports, and commit new events plus their header.
 * The file and memory stores differ only here.
 */
interface Medium {
  /** Where the sessions live; empty for the memory medium. */
  readonly dir: string;
  read(id: string): Promise<StoredState | null>;
  heads(): Promise<SessionHeader[]>;
  commit(id: string, header: SessionHeader, events: readonly SessionEvent[]): Promise<void>;
}

/** A parsed segment: its complete events, and whether a torn tail was dropped. */
interface ParsedSegment {
  events: SessionEvent[];
  torn: boolean;
}

/** One session's directory: header.json + log/<firstSeq>.jsonl segments. */
class FileMedium implements Medium {
  constructor(readonly dir: string) {}

  private sessionPath(id: string): string {
    return join(this.dir, id);
  }

  private legacyPath(id: string): string {
    return join(this.dir, id + LEGACY_SUFFIX);
  }

  /** Read one session, migrating its v0 file first when no v1 header exists. */
  async read(id: string): Promise<StoredState | null> {
    let header = await this.readHeader(id);
    if (header === null) {
      if (await fs.exists(this.legacyPath(id))) {
        header = await this.migrate(id);
      } else if (await fs.exists(this.sessionPath(id))) {
        throw corrupt('session "' + id + '": ' + HEADER_NAME + " is missing");
      } else {
        return null;
      }
    }
    const events = await this.readEvents(id);
    return { header, events };
  }

  /** Every session the root holds: v1 headers, plus v0 files no v1 directory shadows. */
  async heads(): Promise<SessionHeader[]> {
    let entries: { name: string; isDirectory(): boolean }[];
    try {
      entries = await fs.readdir(this.dir, { withFileTypes: true });
    } catch (error) {
      if (isMissing(error)) return [];
      throw error;
    }
    const found = new Map<string, SessionHeader>();
    for (const entry of entries) {
      if (entry.isDirectory()) {
        try {
          const header = await this.readHeader(entry.name);
          if (header !== null) found.set(header.id, header);
        } catch {
          // A damaged header hides one session from the list, never the list.
        }
        continue;
      }
      if (!entry.name.endsWith(LEGACY_SUFFIX) || entry.name.endsWith(LEGACY_TMP_SUFFIX)) continue;
      const id = entry.name.slice(0, -LEGACY_SUFFIX.length);
      if (!ID_PATTERN.test(id) || found.has(id)) continue;
      try {
        found.set(id, await this.readLegacyHeader(id));
      } catch {
        // A damaged v0 file is skipped; loading it still reports the problem.
      }
    }
    return [...found.values()];
  }

  /** Append one immutable segment, then publish the new header. */
  async commit(id: string, header: SessionHeader, events: readonly SessionEvent[]): Promise<void> {
    if (events.length > 0) {
      const logDir = join(this.sessionPath(id), LOG_DIR);
      await fs.mkdir(logDir, { recursive: true });
      const path = join(logDir, segmentName(events[0].seq));
      if (await fs.exists(path)) {
        throw new Error('session "' + id + '": segment ' + segmentName(events[0].seq)
          + " already exists; refusing to overwrite committed events");
      }
      await this.writeSegmentFile(path, events);
    }
    await fs.mkdir(this.sessionPath(id), { recursive: true });
    await this.writeHeader(id, header);
  }

  /** One header file, or null when the session has none yet. */
  private async readHeader(id: string): Promise<SessionHeader | null> {
    const path = join(this.sessionPath(id), HEADER_NAME);
    let text: string;
    try {
      text = await fs.readFile(path, "utf8");
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      throw corrupt('session "' + id + '": ' + HEADER_NAME + " is not valid JSON");
    }
    return toHeader(value, id);
  }

  /** Replace the header atomically: a reader sees the old one or the new one, never half. */
  private async writeHeader(id: string, header: SessionHeader): Promise<void> {
    const path = join(this.sessionPath(id), HEADER_NAME);
    const temporary = path + ".tmp";
    await fs.writeFile(temporary, JSON.stringify(header) + "\n");
    await fs.rename(temporary, path);
  }

  /** The v0 header `list()` reports without a full read of anything else. */
  private async readLegacyHeader(id: string): Promise<SessionHeader> {
    const path = this.legacyPath(id);
    const record = toLegacyRecord(JSON.parse(await fs.readFile(path, "utf8")), id, path);
    const header: SessionHeader = {
      version: SESSION_FORMAT_VERSION,
      id,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      title: record.title,
    };
    return header;
  }

  /** Every committed event, in seq order, with a damaged last segment repaired in place. */
  private async readEvents(id: string): Promise<SessionEvent[]> {
    const logDir = join(this.sessionPath(id), LOG_DIR);
    let names: string[];
    try {
      names = await fs.readdir(logDir);
    } catch (error) {
      if (isMissing(error)) return [];
      throw error;
    }
    const segments: { name: string; firstSeq: number }[] = [];
    for (const name of names) {
      const match = SEGMENT_NAME.exec(name);
      if (match !== null) segments.push({ name, firstSeq: Number(match[1]) });
    }
    segments.sort((left, right) => left.firstSeq - right.firstSeq);
    const events: SessionEvent[] = [];
    for (const [index, segment] of segments.entries()) {
      if (segment.firstSeq !== events.length) {
        throw corrupt('session "' + id + '": segment ' + segment.name + " starts at seq "
          + String(segment.firstSeq) + ", expected " + String(events.length));
      }
      const path = join(logDir, segment.name);
      const source = 'session "' + id + '" segment ' + segment.name;
      const last = index === segments.length - 1;
      const parsed = this.parseSegment(await fs.readFile(path, "utf8"), events.length, source, last);
      events.push(...parsed.events);
      if (parsed.torn) await this.repairSegment(id, path, parsed.events);
    }
    return events;
  }

  /**
   * Split one segment's text into its complete events. A blank line, an
   * unparsable line or an invalid event ends the run; in the last segment that
   * end is a torn tail, anywhere else it refuses the session.
   */
  private parseSegment(text: string, baseSeq: number, source: string, recoverable: boolean): ParsedSegment {
    const events: SessionEvent[] = [];
    const lines = text.split("\n");
    if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
    for (const [index, line] of lines.entries()) {
      const seq = baseSeq + events.length;
      try {
        if (line.trim().length === 0) throw corrupt(source + ": blank line " + String(index + 1));
        events.push(parseEvent(JSON.parse(line), seq, source));
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        if (!recoverable) throw corrupt(source + ": line " + String(index + 1) + ": " + detail);
        return { events, torn: true };
      }
    }
    return { events, torn: false };
  }

  /**
   * Turn a damaged segment into `<name>.torn` and restore the events that were
   * complete before the damage under the same name, so seq stays contiguous.
   */
  private async repairSegment(id: string, path: string, kept: readonly SessionEvent[]): Promise<void> {
    const torn = path + TORN_SUFFIX;
    if (await fs.exists(torn)) await fs.unlink(torn);
    await fs.rename(path, torn);
    if (kept.length === 0) return;
    try {
      await this.writeSegmentFile(path, kept);
    } catch (error) {
      // Put the damaged file back: losing readable events is worse than a retry.
      await fs.rename(torn, path).catch(() => undefined);
      throw error;
    }
  }

  /** Write one whole segment through a temporary file, replacing nothing. */
  private async writeSegmentFile(path: string, events: readonly SessionEvent[]): Promise<void> {
    const body = events.map((event) => encodeEvent(event)).join("\n") + "\n";
    const temporary = path + ".tmp";
    await fs.writeFile(temporary, body);
    await fs.rename(temporary, path);
  }

  /** Migrate one v0 file into the v1 layout: segments first, header last, then drop the old file. */
  private async migrate(id: string): Promise<SessionHeader> {
    const legacyPath = this.legacyPath(id);
    const text = await fs.readFile(legacyPath, "utf8");
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      throw corrupt('session "' + id + '": ' + id + LEGACY_SUFFIX + " is not valid JSON");
    }
    const record = toLegacyRecord(value, id, legacyPath);
    const events = eventsFrom(this.inputsOf(record), 0, record.updatedAt);
    const view = foldSession(events);
    if (record.title.length > 0 && record.title !== view.title) {
      events.push(eventAt({ type: "title/set", data: { title: record.title } }, events.length, record.updatedAt, "v0 title"));
    }
    await fs.mkdir(join(this.sessionPath(id), LOG_DIR), { recursive: true });
    if (events.length > 0) await this.writeSegmentIdempotent(id, events);
    const header: SessionHeader = {
      version: SESSION_FORMAT_VERSION,
      id,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      title: events.length > 0 ? foldSession(events).title : record.title,
    };
    // The header rename is the migration's commit point: before it a crash
    // leaves v0 authoritative, after it v1 is.
    await this.writeHeader(id, header);
    try {
      await fs.unlink(legacyPath);
    } catch {
      // A surviving v0 file is shadowed by the v1 directory; list() prefers v1.
    }
    return header;
  }

  /** Reuse a migration segment already on disk when it is byte-identical, refuse it otherwise. */
  private async writeSegmentIdempotent(id: string, events: readonly SessionEvent[]): Promise<void> {
    const logDir = join(this.sessionPath(id), LOG_DIR);
    const path = join(logDir, segmentName(events[0].seq));
    const body = events.map((event) => encodeEvent(event)).join("\n") + "\n";
    if (await fs.exists(path)) {
      const existing = await fs.readFile(path, "utf8");
      if (existing === body) return;
      throw new Error('session "' + id + '": segment ' + segmentName(events[0].seq)
        + " already exists with different content; refusing to migrate over it");
    }
    const temporary = path + ".tmp";
    await fs.writeFile(temporary, body);
    await fs.rename(temporary, path);
  }

  /** The events a v0 record's messages become. */
  private inputsOf(record: SessionRecord): SessionEventInput[] {
    const inputs: SessionEventInput[] = [];
    for (const message of record.messages) {
      const input = messageInput(message);
      if (input !== undefined) inputs.push(input);
    }
    return inputs;
  }
}

/** The same semantics for a host with no directory: events and headers live in this process. */
class MemoryMedium implements Medium {
  readonly dir = "";
  private readonly sessions = new Map<string, StoredState>();

  async read(id: string): Promise<StoredState | null> {
    const stored = this.sessions.get(id);
    if (stored === undefined) return null;
    return { header: { ...stored.header }, events: stored.events.slice() };
  }

  async heads(): Promise<SessionHeader[]> {
    return [...this.sessions.values()].map((stored) => ({ ...stored.header }));
  }

  async commit(id: string, header: SessionHeader, events: readonly SessionEvent[]): Promise<void> {
    const stored = this.sessions.get(id);
    const base = stored?.events ?? [];
    if (events.length > 0 && events[0].seq !== base.length) {
      throw new Error('session "' + id + '": appended events start at seq ' + String(events[0].seq)
        + ", expected " + String(base.length));
    }
    this.sessions.set(id, { header: { ...header }, events: [...base, ...events] });
  }
}

/**
 * Build a store over one medium. Every read-modify-write runs on a per-id
 * queue, so two concurrent saves of the same session serialize instead of
 * computing the same seq and fighting over one segment name.
 */
function createStore(medium: Medium): SessionLogStore {
  const queues = new Map<string, Promise<unknown>>();

  function serialize<T>(id: string, work: () => Promise<T>): Promise<T> {
    assertId(id);
    const previous = queues.get(id);
    const run = previous === undefined
      ? Promise.resolve().then(work)
      : previous.then(work, work);
    const tail = run.then(() => undefined, () => undefined);
    queues.set(id, tail);
    void tail.then(() => {
      if (queues.get(id) === tail) queues.delete(id);
    });
    return run;
  }

  async function openUnlocked(id: string): Promise<StoredSession | null> {
    const state = await medium.read(id);
    if (state === null) return null;
    const view = foldSession(state.events);
    const plan = planRepair(state.events, view);
    if (plan.inputs.length === 0) return { header: state.header, events: state.events, view };
    const repaired = eventsFrom(plan.inputs, state.events.length, Date.now());
    const events = [...state.events, ...repaired];
    const repairedView = foldSession(events);
    const header = headerFor(id, state.header, repairedView, state.header.createdAt, state.header.updatedAt, state.header.cwd);
    try {
      // Best effort: a read-only root still shows the repaired history.
      await medium.commit(id, header, repaired);
    } catch {
      return { header, events, view: repairedView };
    }
    return { header, events, view: repairedView };
  }

  // Async on purpose: a bad id rejects the promise instead of throwing before
  // the caller ever sees one.
  async function open(id: string): Promise<StoredSession | null> {
    return serialize(id, () => openUnlocked(id));
  }

  async function append(id: string, inputs: readonly SessionEventInput[]): Promise<SessionEvent[]> {
    return serialize(id, async () => {
      const state = await medium.read(id);
      const base = state?.events ?? [];
      const now = Date.now();
      const events = eventsFrom(inputs, base.length, now);
      if (events.length === 0) {
        if (state === null) await medium.commit(id, headerFor(id, null, foldSession([]), now, now, undefined), []);
        return [];
      }
      const view = foldSession([...base, ...events]);
      const last = events[events.length - 1];
      const updatedAt = Math.max(state?.header.updatedAt ?? last.at, last.at);
      const header = headerFor(id, state?.header ?? null, view, now, updatedAt, state?.header?.cwd);
      await medium.commit(id, header, events);
      return events;
    });
  }

  async function save(session: SessionRecord): Promise<void> {
    assertId(session.id);
    await serialize(session.id, async () => {
      const state = await medium.read(session.id);
      const base = state?.events ?? [];
      const stored = foldSession(base);
      const incoming = messagesOf(session);
      const aligned = alignSuffix(stored.messages, incoming);
      if (aligned === 0 && stored.messages.length > 0) {
        // Nothing the caller handed back matches the stored tail: either the
        // whole history was trimmed away or it was rewritten. A trimmed history
        // still overlaps at its suffix, so this is a rewrite — an append-only
        // log has no way to honour it.
        throw new Error("session history diverged: " + session.id);
      }
      const appended: SessionEvent[] = [];
      const push = (input: SessionEventInput): void => {
        appended.push(eventAt(input, base.length + appended.length, session.updatedAt, "session save"));
      };
      for (const message of incoming.slice(aligned)) {
        const input = messageInput(message);
        if (input !== undefined) push(input);
      }
      const usage = usageDelta(session.usage, stored.usage);
      if (usage !== undefined) push({ type: "usage", data: usage });
      let view = foldSession([...base, ...appended]);
      const wanted = session.title.trim();
      if (wanted.length > 0 && wanted !== view.title) {
        push({ type: "title/set", data: { title: wanted } });
        view = foldSession([...base, ...appended]);
      }
      const header = headerFor(session.id, state?.header ?? null, view, session.createdAt, session.updatedAt, state?.header?.cwd);
      await medium.commit(session.id, header, appended);
    });
  }

  async function load(id: string): Promise<SessionRecord | null> {
    const stored = await open(id);
    if (stored === null) return null;
    const record: SessionRecord = {
      id: stored.header.id,
      title: stored.view.title,
      createdAt: stored.header.createdAt,
      updatedAt: stored.header.updatedAt,
      messages: stored.view.messages,
    };
    const usage = stored.view.usage;
    if (usage.promptTokens > 0 || usage.completionTokens > 0) record.usage = usage;
    return record;
  }

  async function list(): Promise<SessionSummary[]> {
    const heads = await medium.heads();
    // SessionSummary is frozen to { id, title, updatedAt } (PLAN/08 §5): the
    // list page never needs createdAt, and reading it would mean reading more.
    const summaries = heads.map((header) => ({
      id: header.id,
      title: header.title,
      updatedAt: header.updatedAt,
    }));
    summaries.sort((left, right) => (right.updatedAt - left.updatedAt) || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
    return summaries;
  }

  async function latest(): Promise<SessionRecord | null> {
    const first = (await list())[0];
    return first === undefined ? null : load(first.id);
  }

  return { dir: medium.dir, open, append, save, load, list, latest };
}

/** Sessions as a directory of headers and immutable segments under `dir`. */
export function createFileStore(dir: string): SessionLogStore {
  return createStore(new FileMedium(dir));
}

/** Sessions that live as long as the process, with the same semantics as a file store. */
export function createMemoryStore(): SessionLogStore {
  return createStore(new MemoryMedium());
}
