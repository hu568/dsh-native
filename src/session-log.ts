/**
 * Session event log: the event vocabulary, its validation/JSON codec, and the
 * pure projections every reader of a session goes through.
 *
 * Boundary — this module is pure and synchronous: no file system, no paths, no
 * timers, no nsh. `session-store.ts` owns the directory layout, header, segment
 * files, migration and repair persistence; it calls in here for
 * `parseEvent` / `encodeEvent` (one JSON line ⇄ one event), `foldSession` /
 * `planRepair` (events → messages/title/usage/repair inputs). `session.ts` is
 * only the facade. The dependency arrow is always
 * `session-store.ts → session-log.ts`, never the reverse, and the only imports
 * are `import type` from `./model`, so this file has no runtime dependencies at
 * all (it runs under plain Node in `tests/unit`).
 *
 * Why an event log instead of a saved `messages` array: appending can never
 * rewrite what the user already saw (so trimming history for one request stays
 * a request-local copy), a crash leaves a valid prefix instead of half a JSON
 * file, and title/usage become projections of one source of truth instead of
 * fields a writer can forget to update.
 *
 * The store turns a `SessionEventInput` into a committed event with:
 * `parseEvent({ seq, at: input.at ?? Date.now(), type: input.type, data: input.data }, seq, source)`.
 * That is the only constructor of a committed event; assigning `seq` yourself is
 * what the validator exists to reject.
 */

import type { Message, ToolCall, Usage } from "./model";

/** `Usage` lives in `./model` (it is also the wire type); re-exported so callers
 * can import every session type from this module without two sources of truth. */
export type { Usage } from "./model";

/**
 * Version of the on-disk session format. `SessionHeader.version` must equal it;
 * the store (not this module) validates the header and refuses other versions.
 */
export const SESSION_FORMAT_VERSION = 1;

/**
 * Why a turn stopped, matching `AgentEvent`'s `done.reason` in `./model`.
 * Events do not carry it (PLAN/08 §15: no turn boundaries in the log); it is
 * exported here so the agent and UI can name the reason without importing a
 * log-only type from somewhere else.
 */
export type TurnEndReason = "stop" | "max_steps" | "aborted" | "error";

/**
 * One committed event, discriminated by `type`.
 *
 * Invariants enforced when parsing and when folding: `seq` starts at 0 and is
 * contiguous, `at` is a non-negative epoch-millisecond integer, and every
 * payload has exactly the fields listed — unknown types and unknown fields are
 * rejected (the vocabulary is closed; there are no plugin/ignorable events).
 */
export type SessionEvent =
  | { seq: number; at: number; type: "user/message"; data: { content: string } }
  | { seq: number; at: number; type: "assistant/message"; data: { content: string; toolCalls?: ToolCall[] } }
  | { seq: number; at: number; type: "tool/result"; data: { toolCallId: string; content: string; isError?: boolean } }
  | { seq: number; at: number; type: "usage"; data: { promptTokens: number; completionTokens: number } }
  | { seq: number; at: number; type: "title/set"; data: { title: string } }
  | { seq: number; at: number; type: "session/recovered"; data: { reason: string; addedToolResults: number } };

/**
 * An event proposed for append: the committed event minus the two fields the
 * store assigns. Derived from `SessionEvent` by key remapping instead of being
 * written out a second time, so a payload change cannot make the two unions
 * drift apart.
 */
export type SessionEventInput = {
  [E in SessionEvent as E["type"]]: { type: E["type"]; data: E["data"]; at?: number };
}[SessionEvent["type"]];

/** The session's storage metadata. Written and validated by the store; `title`
 * is a cache of the projected title so `list()` never reads the event log. */
export interface SessionHeader {
  version: number;
  id: string;
  createdAt: number;
  updatedAt: number;
  title: string;
  cwd?: string;
}

/** The complete projection of a session log. */
export interface SessionView {
  messages: Message[];
  title: string;
  usage: Usage;
}

/** Whole-log counts for status lines; every field is derived, none is stored. */
export interface SessionStats {
  messages: number;
  userMessages: number;
  assistantMessages: number;
  toolResults: number;
  toolCalls: number;
  turns: number;
}

/** What `load()` hands the UI: the projection plus its identity. */
export interface SessionRecord {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: Message[];
  usage?: Usage;
}

/** One row of the session list; `list()` reads only the header for these. */
export interface SessionSummary {
  id: string;
  title: string;
  updatedAt: number;
}

/** Synthetic events that close an interrupted turn, plus what was done. */
export interface RepairPlan {
  inputs: SessionEventInput[];
  notes: string[];
}

/** Field names of the committed-event envelope, used by the exact-keys check. */
const EVENT_KEYS = ["seq", "at", "type", "data"] as const;

/** The marker a repaired tool call carries. The literal `TOOL_OUTCOME_UNKNOWN` is
 * part of the contract (PLAN/08 §7.4): tests look for it, and it tells the model
 * the outcome was never recorded. */
export const TOOL_OUTCOME_UNKNOWN = "TOOL_OUTCOME_UNKNOWN";

/** Recovery reason written into every `session/recovered` event by `planRepair`. */
export const RECOVERED_REASON = "open-tool-call";

/**
 * Describe a rejected value for an error message without ever throwing.
 * JSON.stringify covers the JSON cases; the fallbacks cover values JSON cannot
 * represent (BigInt, functions, symbols, cycles), because those are exactly the
 * values this module exists to reject.
 */
function show(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "bigint") return `${String(value)}n`;
  if (typeof value === "function" || typeof value === "symbol") return String(value);
  try {
    const text = JSON.stringify(value);
    return text === undefined ? String(value) : text;
  } catch {
    return String(value);
  }
}

/**
 * Require a plain object. Rejecting exotic prototypes keeps a class instance or
 * a getter-carrying object from smuggling a second shape through validation.
 */
function asRecord(value: unknown, source: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError(`${source}: expected a plain object, got ${show(value)}`);
  }
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    const name = prototype?.constructor?.name ?? "null-prototype";
    throw new TypeError(`${source}: expected a plain object, got a ${name} instance`);
  }
  return value as Record<string, unknown>;
}

/** Reject unknown fields: the vocabulary is closed, so a typo must fail on read
 * instead of being silently carried along (PLAN/08 §5). */
function assertOnlyKeys(record: Record<string, unknown>, allowed: readonly string[], source: string): void {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) {
      throw new TypeError(`${source}: unknown field ${JSON.stringify(key)}`);
    }
  }
}

function readString(value: unknown, field: string, source: string): string {
  if (typeof value !== "string") {
    throw new TypeError(`${source}: ${field} must be a string, got ${show(value)}`);
  }
  return value;
}

function readNonEmptyString(value: unknown, field: string, source: string): string {
  const text = readString(value, field, source);
  if (text.length === 0) throw new TypeError(`${source}: ${field} must not be empty`);
  return text;
}

/** `seq` and `at`: non-negative safe integers. `-0` is rejected too, because it
 * survives as a distinct value in memory even though JSON writes it as `0`. */
function readPosition(value: unknown, field: string, source: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || Object.is(value, -0)) {
    throw new TypeError(`${source}: ${field} must be a non-negative safe integer, got ${show(value)}`);
  }
  return value;
}

function readBoolean(value: unknown, field: string, source: string): boolean {
  if (typeof value !== "boolean") {
    throw new TypeError(`${source}: ${field} must be a boolean, got ${show(value)}`);
  }
  return value;
}

/**
 * Validate and detach a model tool-call array.
 *
 * Strict for the same reason as everything else here: these calls are replayed
 * to a provider, and a call without an id would break the `tool_call_id`
 * pairing that `planRepair` relies on.
 */
function readToolCalls(value: unknown, source: string): ToolCall[] {
  if (!Array.isArray(value)) {
    throw new TypeError(`${source}: toolCalls must be an array, got ${show(value)}`);
  }
  const calls: ToolCall[] = [];
  for (const [index, item] of value.entries()) {
    const itemSource = `${source}[${index}]`;
    const record = asRecord(item, itemSource);
    assertOnlyKeys(record, ["id", "type", "function"], itemSource);
    const id = readNonEmptyString(record.id, "id", itemSource);
    if (record.type !== "function") {
      throw new TypeError(`${itemSource}: type must be "function", got ${show(record.type)}`);
    }
    const fn = asRecord(record.function, `${itemSource}.function`);
    assertOnlyKeys(fn, ["name", "arguments"], `${itemSource}.function`);
    calls.push({
      id,
      type: "function",
      function: {
        name: readNonEmptyString(fn.name, "name", `${itemSource}.function`),
        arguments: readString(fn.arguments, "arguments", `${itemSource}.function`),
      },
    });
  }
  return calls;
}

/** One detached copy of a validated tool-call list; projections must never hand
 * out the log's array because the UI could mutate it in place. */
function cloneToolCalls(calls: readonly ToolCall[]): ToolCall[] {
  return calls.map((call) => ({
    id: call.id,
    type: "function",
    function: { name: call.function.name, arguments: call.function.arguments },
  }));
}

/**
 * One explicit user turn: a prompt typed by a human, or injected context the app
 * decided to show the model as a user message.
 */
export function userMessage(content: string): SessionEventInput {
  return { type: "user/message", data: { content: readString(content, "content", "userMessage()") } };
}

/**
 * One assembled assistant message. `toolCalls` is optional: a final answer has
 * none, a tool-using step has one or more. An empty array means the same as
 * absent (the projection omits `tool_calls` for both).
 */
export function assistantMessage(content: string, toolCalls?: ToolCall[]): SessionEventInput {
  const data: { content: string; toolCalls?: ToolCall[] } = {
    content: readString(content, "content", "assistantMessage()"),
  };
  if (toolCalls !== undefined) data.toolCalls = readToolCalls(toolCalls, "assistantMessage() toolCalls");
  return { type: "assistant/message", data };
}

/**
 * One tool outcome as the model sees it. `content` is already model-facing text
 * (failures start with `Error: `); `isError` is presentation state only, so the
 * wire message stays a plain `tool` message either way.
 */
export function toolResult(toolCallId: string, content: string, isError?: boolean): SessionEventInput {
  const data: { toolCallId: string; content: string; isError?: boolean } = {
    toolCallId: readNonEmptyString(toolCallId, "toolCallId", "toolResult()"),
    content: readString(content, "content", "toolResult()"),
  };
  if (isError !== undefined) data.isError = readBoolean(isError, "isError", "toolResult()");
  return { type: "tool/result", data };
}

/** Token accounting for one request; `deriveUsage` sums these events. */
export function usageEvent(promptTokens: number, completionTokens: number): SessionEventInput {
  return {
    type: "usage",
    data: {
      promptTokens: readPosition(promptTokens, "promptTokens", "usageEvent()"),
      completionTokens: readPosition(completionTokens, "completionTokens", "usageEvent()"),
    },
  };
}

/** Rename or retitle. The event is the source of truth; the header only caches
 * the winning title for the list page. */
export function titleSet(title: string): SessionEventInput {
  return { type: "title/set", data: { title: readString(title, "title", "titleSet()") } };
}

/** Record that the store closed an interrupted tail. `reason` names the rule
 * that fired (currently only `open-tool-call`), `addedToolResults` how many
 * synthetic results were appended. */
export function recovered(reason: string, addedToolResults: number): SessionEventInput {
  return {
    type: "session/recovered",
    data: {
      reason: readString(reason, "reason", "recovered()"),
      addedToolResults: readPosition(addedToolResults, "addedToolResults", "recovered()"),
    },
  };
}

/**
 * Validate one decoded JSON value as the event at `seq` and return a detached,
 * exactly-shaped copy.
 *
 * `source` names where the value came from (a segment file plus line number);
 * every error message carries it, so a corrupt log points at the offending line
 * instead of failing somewhere inside the projection. `seq` is the position the
 * caller read it at, not something the file may choose: a mismatch is corruption.
 */
export function parseEvent(value: unknown, seq: number, source: string): SessionEvent {
  const expectedSeq = readPosition(seq, "expected seq", source);
  const record = asRecord(value, source);
  assertOnlyKeys(record, EVENT_KEYS, source);
  const storedSeq = readPosition(record.seq, "seq", source);
  if (storedSeq !== expectedSeq) {
    throw new TypeError(`${source}: event seq ${storedSeq} is not the expected position ${expectedSeq}`);
  }
  const at = readPosition(record.at, "at", source);
  const type = record.type;
  if (typeof type !== "string") {
    throw new TypeError(`${source}: event type must be a string, got ${show(type)}`);
  }
  const dataSource = `${source} (${type} data)`;
  const data = asRecord(record.data, dataSource);
  switch (type) {
    case "user/message": {
      assertOnlyKeys(data, ["content"], dataSource);
      return { seq: expectedSeq, at, type, data: { content: readString(data.content, "content", dataSource) } };
    }
    case "assistant/message": {
      assertOnlyKeys(data, ["content", "toolCalls"], dataSource);
      const payload: { content: string; toolCalls?: ToolCall[] } = {
        content: readString(data.content, "content", dataSource),
      };
      if (Object.hasOwn(data, "toolCalls")) payload.toolCalls = readToolCalls(data.toolCalls, dataSource);
      return { seq: expectedSeq, at, type, data: payload };
    }
    case "tool/result": {
      assertOnlyKeys(data, ["toolCallId", "content", "isError"], dataSource);
      const payload: { toolCallId: string; content: string; isError?: boolean } = {
        toolCallId: readNonEmptyString(data.toolCallId, "toolCallId", dataSource),
        content: readString(data.content, "content", dataSource),
      };
      if (Object.hasOwn(data, "isError")) payload.isError = readBoolean(data.isError, "isError", dataSource);
      return { seq: expectedSeq, at, type, data: payload };
    }
    case "usage": {
      assertOnlyKeys(data, ["promptTokens", "completionTokens"], dataSource);
      return {
        seq: expectedSeq,
        at,
        type,
        data: {
          promptTokens: readPosition(data.promptTokens, "promptTokens", dataSource),
          completionTokens: readPosition(data.completionTokens, "completionTokens", dataSource),
        },
      };
    }
    case "title/set": {
      assertOnlyKeys(data, ["title"], dataSource);
      return { seq: expectedSeq, at, type, data: { title: readString(data.title, "title", dataSource) } };
    }
    case "session/recovered": {
      assertOnlyKeys(data, ["reason", "addedToolResults"], dataSource);
      return {
        seq: expectedSeq,
        at,
        type,
        data: {
          reason: readString(data.reason, "reason", dataSource),
          addedToolResults: readPosition(data.addedToolResults, "addedToolResults", dataSource),
        },
      };
    }
    default:
      throw new TypeError(`${source}: unknown session event type ${JSON.stringify(type)}`);
  }
}

/**
 * Encode one committed event as a single line (no trailing newline; the store
 * joins lines). Validation runs first, so the writer can never persist an event
 * its own reader will refuse.
 */
export function encodeEvent(event: SessionEvent): string {
  const parsed = parseEvent(event, event.seq, "encodeEvent");
  return JSON.stringify(parsed);
}

/**
 * Project the message-producing events into the model-facing history.
 *
 * Only user/assistant/tool events become messages: `usage`, `title/set` and
 * `session/recovered` are log facts, not conversation. There is deliberately no
 * system message — the agent recomputes the system prompt per request, and
 * persisting a stale one would only lie to the model (PLAN/08 §5).
 */
export function deriveMessages(events: readonly SessionEvent[]): Message[] {
  const messages: Message[] = [];
  for (const event of events) {
    switch (event.type) {
      case "user/message":
        messages.push({ role: "user", content: event.data.content });
        break;
      case "assistant/message": {
        const message: Message = { role: "assistant", content: event.data.content };
        // An empty call list is the same as none: the wire message must not carry
        // a tool_calls: [] the model would have to interpret.
        if (event.data.toolCalls !== undefined && event.data.toolCalls.length > 0) {
          message.tool_calls = cloneToolCalls(event.data.toolCalls);
        }
        messages.push(message);
        break;
      }
      case "tool/result":
        messages.push({ role: "tool", content: event.data.content, tool_call_id: event.data.toolCallId });
        break;
      default:
        // usage / title/set / session/recovered add no message.
        break;
    }
  }
  return messages;
}

/** Sum every `usage` event; a session with none reports zero tokens. */
export function deriveUsage(events: readonly SessionEvent[]): Usage {
  let promptTokens = 0;
  let completionTokens = 0;
  for (const event of events) {
    if (event.type !== "usage") continue;
    promptTokens += event.data.promptTokens;
    completionTokens += event.data.completionTokens;
  }
  return { promptTokens, completionTokens };
}

/**
 * Make the first words of the first user message a title.
 *
 * Same rule the pre-refactor store had (first non-empty line, trimmed, at most
 * 60 characters plus an ellipsis, else `新会话`), so existing saved sessions keep
 * their titles and `tests/session.test.ts` keeps passing.
 */
export function titleFor(messages: readonly Message[]): string {
  for (const message of messages) {
    if (message.role !== "user") continue;
    if (typeof message.content !== "string") continue;
    const line = message.content
      .split("\n")
      .map((part) => part.trim())
      .find((part) => part.length > 0);
    if (line !== undefined) return line.length > 60 ? line.slice(0, 60) + "…" : line;
  }
  return "新会话";
}

/** Latest `title/set` wins; without one the title falls back to the first prompt. */
function deriveTitle(events: readonly SessionEvent[], messages: readonly Message[]): string {
  let title: string | undefined;
  for (const event of events) {
    if (event.type === "title/set") title = event.data.title;
  }
  return title ?? titleFor(messages);
}

/**
 * Reject a log whose `seq` is not exactly its array position.
 *
 * This is the one invariant a single event cannot prove, so it lives at the
 * folding boundary: `seq === index` is what makes `log[seq]` addressing, segment
 * naming and resume safe.
 */
function assertContiguous(events: readonly SessionEvent[]): void {
  for (const [index, event] of events.entries()) {
    if (event.seq !== index) {
      throw new TypeError(`session log is not contiguous: event at position ${index} has seq ${event.seq}`);
    }
  }
}

/**
 * Fold a validated event log into the complete view the app reads.
 *
 * Fold-on-open rather than a cached projection: a few thousand events re-fold
 * well under a frame, and the alternative is a cache-invalidation protocol with
 * a single consumer (PLAN/08 §15).
 */
export function foldSession(events: readonly SessionEvent[]): SessionView {
  assertContiguous(events);
  const messages = deriveMessages(events);
  return {
    messages,
    title: deriveTitle(events, messages),
    usage: deriveUsage(events),
  };
}

/**
 * Derive whole-log counts from the view.
 *
 * `turns` counts user messages: the log has no turn boundaries (PLAN/08 §15), so
 * every user message opens exactly one turn. `userMessages` stays separate
 * because the two can diverge once injected user-role context exists.
 */
export function deriveStats(view: SessionView): SessionStats {
  if (typeof view !== "object" || view === null || !Array.isArray(view.messages)) {
    throw new TypeError("deriveStats: view must carry a messages array");
  }
  let userMessages = 0;
  let assistantMessages = 0;
  let toolResults = 0;
  let toolCalls = 0;
  for (const message of view.messages) {
    switch (message.role) {
      case "user":
        userMessages += 1;
        break;
      case "assistant":
        assistantMessages += 1;
        toolCalls += message.tool_calls?.length ?? 0;
        break;
      case "tool":
        toolResults += 1;
        break;
      default:
        break;
    }
  }
  return {
    messages: view.messages.length,
    userMessages,
    assistantMessages,
    toolResults,
    toolCalls,
    turns: userMessages,
  };
}

/** First key of an insertion-ordered map; `Map.keys().next().value` needs an
 * undefined check under `strict`, and the pending map is known non-empty here. */
function firstKey<K>(map: Map<K, unknown>): K {
  for (const key of map.keys()) return key;
  throw new Error("expected a non-empty map");
}

/** Text for a call whose result was never recorded; includes the contract's
 * `TOOL_OUTCOME_UNKNOWN` marker so tests and the model share one vocabulary. */
function unknownOutcomeText(call: ToolCall): string {
  return `Error: ${TOOL_OUTCOME_UNKNOWN}: the turn was interrupted before ${call.function.name} returned. Re-run it only if it is safe to repeat.`;
}

/**
 * Plan the synthetic events that close an interrupted turn (PLAN/08 §7.4).
 *
 * Only the *tail* may be open. Walking the log with a pending-call map (the same
 * shape as DSH's ToolCallRecovery) means a missing result in the middle of the
 * history is not "repairable": appending a result there would invent an outcome
 * in the wrong position. That case throws instead, because silently loading a
 * history with a dangling call is what makes the next request fail at the
 * provider.
 *
 * `view` is the projection of these same events; it is used to assert the
 * repaired assistant really is the projected tail, so a caller that passes a
 * stale or partial view gets a clear error rather than a repair aimed at the
 * wrong place.
 */
export function planRepair(events: readonly SessionEvent[], view: SessionView): RepairPlan {
  assertContiguous(events);
  if (typeof view !== "object" || view === null || !Array.isArray(view.messages)) {
    throw new TypeError("planRepair: view must carry a messages array");
  }
  /** Calls requested by the last assistant message that have no result yet. */
  const pending = new Map<string, ToolCall>();
  /** Index that assistant occupies in `view.messages`. */
  let pendingViewIndex = -1;
  /** Messages projected so far; every message event projects exactly one. */
  let projected = 0;
  const cannotRepair = (callId: string): never => {
    throw new Error(`cannot repair session: tool call ${callId} is missing a result before later messages`);
  };
  for (const event of events) {
    switch (event.type) {
      case "user/message":
        // A new prompt after an unanswered call means the call is not the tail.
        if (pending.size > 0) cannotRepair(firstKey(pending));
        projected += 1;
        break;
      case "assistant/message": {
        // A later assistant message is the same signal: the unanswered call was
        // abandoned mid-history, not interrupted at the tail.
        if (pending.size > 0) cannotRepair(firstKey(pending));
        for (const call of event.data.toolCalls ?? []) pending.set(call.id, call);
        pendingViewIndex = projected;
        projected += 1;
        break;
      }
      case "tool/result":
        pending.delete(event.data.toolCallId);
        projected += 1;
        break;
      default:
        // usage / title/set / session/recovered do not project a message.
        break;
    }
  }
  if (pending.size === 0) return { inputs: [], notes: [] };
  const tail = view.messages.slice(pendingViewIndex + 1);
  if (tail.some((message) => message.role === "user" || message.role === "assistant")) {
    throw new TypeError("planRepair: view does not match events; the open tool call is not the projected tail");
  }
  const inputs: SessionEventInput[] = [];
  const notes: string[] = [];
  // Insertion order is the assistant's tool-call order, which is the order a
  // provider expects results in.
  for (const call of pending.values()) {
    inputs.push(toolResult(call.id, unknownOutcomeText(call), true));
    notes.push(`added a ${TOOL_OUTCOME_UNKNOWN} result for open tool call ${call.id} (${call.function.name})`);
  }
  inputs.push(recovered(RECOVERED_REASON, pending.size));
  return { inputs, notes };
}
