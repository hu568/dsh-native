/**
 * src/session-log.ts: event validation, the JSON codec, and the pure
 * projections that read a session log.
 *
 * Plain Node, no file system: the crash/repair cases that the nsh file-store
 * tests can only reach through a directory are constructed as event streams
 * here. Run: `npm run test:unit` (type stripping comes from
 * tests/resolve-hook.mjs).
 */

import { describe, test } from "node:test";
import assert from "node:assert/strict";

import {
  SESSION_FORMAT_VERSION,
  assistantMessage,
  deriveMessages,
  deriveStats,
  deriveUsage,
  encodeEvent,
  foldSession,
  parseEvent,
  planRepair,
  recovered,
  titleFor,
  titleSet,
  toolResult,
  usageEvent,
  userMessage,
} from "../../src/session-log.ts";

const AT = 1_700_000_000_000;

/**
 * The store's only way from a proposed input to a committed event; tests use it
 * so the event shapes here are exactly the ones a real segment file produces.
 */
function commit(inputs, startSeq = 0) {
  return inputs.map((input, index) => {
    const seq = startSeq + index;
    return parseEvent({ seq, at: AT + seq, type: input.type, data: input.data }, seq, "test:line " + (seq + 1));
  });
}

function call(id, name, args = "{}") {
  return { id, type: "function", function: { name, arguments: args } };
}

describe("event constructors", () => {
  test("build every input with exactly the frozen payload shape", () => {
    assert.equal(SESSION_FORMAT_VERSION, 1);
    assert.deepEqual(userMessage("hi"), { type: "user/message", data: { content: "hi" } });
    assert.deepEqual(assistantMessage("done"), { type: "assistant/message", data: { content: "done" } });
    assert.deepEqual(assistantMessage("", [call("c1", "read")]), {
      type: "assistant/message",
      data: { content: "", toolCalls: [call("c1", "read")] },
    });
    assert.deepEqual(toolResult("c1", "result", true), {
      type: "tool/result",
      data: { toolCallId: "c1", content: "result", isError: true },
    });
    assert.deepEqual(usageEvent(3, 4), { type: "usage", data: { promptTokens: 3, completionTokens: 4 } });
    assert.deepEqual(titleSet("t"), { type: "title/set", data: { title: "t" } });
    assert.deepEqual(recovered("open-tool-call", 2), {
      type: "session/recovered",
      data: { reason: "open-tool-call", addedToolResults: 2 },
    });
  });

  test("constructors that take optional fields omit them when not given", () => {
    assert.equal(Object.hasOwn(assistantMessage("x").data, "toolCalls"), false);
    assert.equal(Object.hasOwn(toolResult("c1", "x"), "at"), false);
  });

  test("reject bad payloads with a TypeError", () => {
    assert.throws(() => userMessage(42), { name: "TypeError", message: /content/ });
    assert.throws(() => assistantMessage(null), { name: "TypeError", message: /content/ });
    assert.throws(() => assistantMessage("", "not-an-array"), { name: "TypeError", message: /toolCalls/ });
    assert.throws(() => assistantMessage("", [{ id: "", type: "function", function: { name: "n", arguments: "" } }]), {
      name: "TypeError",
      message: /id must not be empty/,
    });
    assert.throws(() => assistantMessage("", [{ id: "c1", type: "tool", function: { name: "n", arguments: "" } }]), {
      name: "TypeError",
      message: /must be "function"/,
    });
    assert.throws(() => assistantMessage("", [{ id: "c1", type: "function" }]), { name: "TypeError", message: /function/ });
    assert.throws(() => assistantMessage("", [{ id: "c1", type: "function", function: { name: "n" } }]), {
      name: "TypeError",
      message: /arguments/,
    });
    assert.throws(() => assistantMessage("", [{ id: "c1", type: "function", function: { name: "", arguments: "" } }]), {
      name: "TypeError",
      message: /name must not be empty/,
    });
    assert.throws(() => toolResult("", "x"), { name: "TypeError", message: /toolCallId/ });
    assert.throws(() => toolResult("c1", "x", "yes"), { name: "TypeError", message: /isError/ });
    assert.throws(() => usageEvent(-1, 0), { name: "TypeError", message: /promptTokens/ });
    assert.throws(() => usageEvent(0, 1.5), { name: "TypeError", message: /completionTokens/ });
    assert.throws(() => titleSet(null), { name: "TypeError", message: /title/ });
    assert.throws(() => recovered("reason", -1), { name: "TypeError", message: /addedToolResults/ });
  });
});

describe("parseEvent / encodeEvent", () => {
  const inputs = [
    userMessage("hello"),
    assistantMessage("", [call("c1", "read", '{"path":"a.txt"}'), call("c2", "bash")]),
    toolResult("c1", "contents", false),
    toolResult("c2", "Error: exit 1", true),
    usageEvent(100, 20),
    titleSet("a title"),
    recovered("open-tool-call", 1),
  ];
  const events = commit(inputs);

  test("a committed event survives JSON round-trip unchanged", () => {
    for (const event of events) {
      const line = encodeEvent(event);
      assert.equal(typeof line, "string");
      assert.equal(line.includes("\n"), false);
      const parsed = parseEvent(JSON.parse(line), event.seq, "round-trip");
      assert.deepEqual(parsed, event);
      assert.equal(encodeEvent(parsed), line);
    }
  });

  test("seq must be the position the caller read, not whatever the line says", () => {
    const event = { ...events[0], seq: 7 };
    assert.throws(() => parseEvent(event, 0, "seg 00000000.jsonl:1"), {
      name: "TypeError",
      message: /is not the expected position 0/,
    });
    assert.throws(() => parseEvent(events[0], -1, "source"), { name: "TypeError", message: /expected seq/ });
    assert.throws(() => parseEvent(events[0], 1.5, "source"), { name: "TypeError", message: /expected seq/ });
  });

  test("at must be a non-negative safe integer", () => {
    assert.throws(() => parseEvent({ ...events[0], at: -1 }, 0, "s"), { name: "TypeError", message: /at must be/ });
    assert.throws(() => parseEvent({ ...events[0], at: 1.5 }, 0, "s"), { name: "TypeError", message: /at must be/ });
    assert.throws(() => parseEvent({ ...events[0], at: undefined }, 0, "s"), { name: "TypeError", message: /at must be/ });
    assert.throws(() => parseEvent({ ...events[0], at: -0 }, 0, "s"), { name: "TypeError", message: /at must be/ });
  });

  test("unknown types and unknown fields are rejected", () => {
    assert.throws(() => parseEvent({ seq: 0, at: AT, type: "system/message", data: { content: "x" } }, 0, "s"), {
      name: "TypeError",
      message: /unknown session event type/,
    });
    assert.throws(() => parseEvent({ ...events[0], id: "x" }, 0, "s"), { name: "TypeError", message: /unknown field "id"/ });
    assert.throws(() => parseEvent({ ...events[0], data: { content: "x", extra: 1 } }, 0, "s"), {
      name: "TypeError",
      message: /unknown field "extra"/,
    });
    assert.throws(() => parseEvent({ ...events[0], data: { content: "x", toolCalls: [] } }, 0, "s"), {
      name: "TypeError",
      message: /unknown field "toolCalls"/,
    });
  });

  test("payload shapes are checked field by field", () => {
    assert.throws(() => parseEvent({ seq: 0, at: AT, type: "user/message", data: { content: 1 } }, 0, "s"), {
      name: "TypeError",
      message: /content must be a string/,
    });
    assert.throws(() => parseEvent({ seq: 0, at: AT, type: "user/message", data: [] }, 0, "s"), {
      name: "TypeError",
      message: /plain object/,
    });
    assert.throws(() => parseEvent({ seq: 0, at: AT, type: "tool/result", data: { toolCallId: "", content: "x" } }, 0, "s"), {
      name: "TypeError",
      message: /toolCallId/,
    });
    assert.throws(
      () => parseEvent({ seq: 0, at: AT, type: "tool/result", data: { toolCallId: "c1", content: "x", isError: 1 } }, 0, "s"),
      { name: "TypeError", message: /isError/ },
    );
    assert.throws(() => parseEvent({ seq: 0, at: AT, type: "usage", data: { promptTokens: -1, completionTokens: 0 } }, 0, "s"), {
      name: "TypeError",
      message: /promptTokens/,
    });
    assert.throws(
      () => parseEvent({ seq: 0, at: AT, type: "assistant/message", data: { content: "", toolCalls: [{ id: "c1", type: "function" }] } }, 0, "s"),
      { name: "TypeError", message: /function/ },
    );
    assert.throws(() => parseEvent(null, 0, "seg 00000000.jsonl:3"), { name: "TypeError", message: /seg 00000000.jsonl:3/ });
    assert.throws(() => parseEvent([], 0, "s"), { name: "TypeError", message: /plain object/ });
    assert.throws(() => parseEvent({ seq: 0, at: AT, type: 7, data: {} }, 0, "s"), {
      name: "TypeError",
      message: /event type must be a string/,
    });
  });
});

describe("foldSession / deriveMessages", () => {
  test("projects user, assistant and tool events in order, keeping tool pairing", () => {
    const events = commit([
      userMessage("read a.txt"),
      assistantMessage("", [call("c1", "read", '{"path":"a.txt"}')]),
      toolResult("c1", "hello", false),
      assistantMessage("all read"),
    ]);
    assert.deepEqual(deriveMessages(events), [
      { role: "user", content: "read a.txt" },
      { role: "assistant", content: "", tool_calls: [call("c1", "read", '{"path":"a.txt"}')] },
      { role: "tool", content: "hello", tool_call_id: "c1" },
      { role: "assistant", content: "all read" },
    ]);
  });

  test("omits tool_calls for an empty call list, so the wire shape stays a plain message", () => {
    const messages = deriveMessages(commit([assistantMessage("", [])]));
    assert.deepEqual(messages, [{ role: "assistant", content: "" }]);
    assert.equal(Object.hasOwn(messages[0], "tool_calls"), false);
  });

  test("log-only events add no message", () => {
    const events = commit([userMessage("hi"), usageEvent(1, 2), titleSet("t"), recovered("open-tool-call", 1)]);
    assert.deepEqual(deriveMessages(events), [{ role: "user", content: "hi" }]);
  });

  test("returned messages are detached copies of the log", () => {
    const events = commit([assistantMessage("", [call("c1", "read")])]);
    const first = deriveMessages(events);
    first[0].tool_calls[0].id = "tampered";
    assert.equal(deriveMessages(events)[0].tool_calls[0].id, "c1");
    assert.notEqual(deriveMessages(events), deriveMessages(events));
  });

  test("foldSession returns messages, title and summed usage", () => {
    const events = commit([
      userMessage("fix the build\nplease"),
      usageEvent(100, 10),
      assistantMessage("done"),
      usageEvent(50, 5),
    ]);
    const view = foldSession(events);
    assert.deepEqual(view.messages.map((message) => message.role), ["user", "assistant"]);
    assert.equal(view.title, "fix the build");
    assert.deepEqual(view.usage, { promptTokens: 150, completionTokens: 15 });
    assert.deepEqual(deriveUsage(events), { promptTokens: 150, completionTokens: 15 });
  });

  test("an empty log folds to an empty view", () => {
    assert.deepEqual(foldSession([]), { messages: [], title: "新会话", usage: { promptTokens: 0, completionTokens: 0 } });
  });

  test("title/set wins over the first prompt; the last one wins", () => {
    assert.equal(foldSession(commit([userMessage("first prompt"), titleSet("renamed")])).title, "renamed");
    assert.equal(foldSession(commit([titleSet("one"), userMessage("first"), titleSet("two")])).title, "two");
    assert.equal(foldSession(commit([titleSet("only")])).title, "only");
  });

  test("rejects a log whose seq is not its position", () => {
    const events = commit([userMessage("a"), assistantMessage("b")]);
    events[1] = { ...events[1], seq: 5 };
    assert.throws(() => foldSession(events), { name: "TypeError", message: /not contiguous/ });
  });
});

describe("titleFor", () => {
  test("takes the first non-empty line of the first user message", () => {
    assert.equal(titleFor([{ role: "system", content: "s" }, { role: "user", content: "  fix the build\nplease" }]), "fix the build");
  });

  test("skips blank user messages and non-user roles", () => {
    assert.equal(
      titleFor([
        { role: "assistant", content: "ignored" },
        { role: "user", content: "   \n\n " },
        { role: "user", content: "second prompt" },
      ]),
      "second prompt",
    );
  });

  test("truncates to 60 characters and marks the cut", () => {
    const long = "x".repeat(61);
    const title = titleFor([{ role: "user", content: long }]);
    assert.equal(title, "x".repeat(60) + "…");
    assert.equal(title.length, 61);
    assert.equal(titleFor([{ role: "user", content: "x".repeat(60) }]), "x".repeat(60));
  });

  test("falls back when there is no user message", () => {
    assert.equal(titleFor([]), "新会话");
    assert.equal(titleFor([{ role: "assistant", content: "hi" }]), "新会话");
  });
});

describe("deriveStats", () => {
  test("counts messages, tool calls and turns", () => {
    const view = foldSession(
      commit([
        userMessage("one"),
        assistantMessage("", [call("c1", "read"), call("c2", "bash")]),
        toolResult("c1", "a"),
        toolResult("c2", "b"),
        assistantMessage("done"),
        userMessage("two"),
        assistantMessage("", [call("c3", "ls")]),
        toolResult("c3", "c"),
        assistantMessage("done again"),
      ]),
    );
    assert.deepEqual(deriveStats(view), {
      messages: 9,
      userMessages: 2,
      assistantMessages: 4,
      toolResults: 3,
      toolCalls: 3,
      turns: 2,
    });
  });

  test("a malformed view is a programming error", () => {
    assert.throws(() => deriveStats({ messages: null }), { name: "TypeError", message: /messages array/ });
  });
});

describe("planRepair", () => {
  test("repairs a tail tool call and marks the recovery", () => {
    const events = commit([userMessage("read it"), assistantMessage("", [call("c1", "read")])]);
    const plan = planRepair(events, foldSession(events));
    assert.equal(plan.inputs.length, 2);
    assert.deepEqual(plan.inputs[0], {
      type: "tool/result",
      data: {
        toolCallId: "c1",
        content: "Error: TOOL_OUTCOME_UNKNOWN: the turn was interrupted before read returned. Re-run it only if it is safe to repeat.",
        isError: true,
      },
    });
    assert.deepEqual(plan.inputs[1], { type: "session/recovered", data: { reason: "open-tool-call", addedToolResults: 1 } });
    assert.equal(plan.notes.length, 1);
    assert.match(plan.notes[0], /TOOL_OUTCOME_UNKNOWN/);
    assert.match(plan.notes[0], /read/);
  });

  test("repairs only the calls that are still open, in assistant order", () => {
    const events = commit([
      assistantMessage("", [call("c1", "read"), call("c2", "bash"), call("c3", "ls")]),
      toolResult("c2", "bash done"),
    ]);
    const plan = planRepair(events, foldSession(events));
    assert.deepEqual(plan.inputs.map((input) => input.data.toolCallId ?? input.data.reason), ["c1", "c3", "open-tool-call"]);
    assert.equal(plan.inputs.at(-1).data.addedToolResults, 2);
  });

  test("a complete log needs no repair", () => {
    const complete = commit([
      userMessage("go"),
      assistantMessage("", [call("c1", "read")]),
      toolResult("c1", "ok"),
      assistantMessage("done"),
    ]);
    assert.deepEqual(planRepair(complete, foldSession(complete)), { inputs: [], notes: [] });
    const noCalls = commit([userMessage("hi"), assistantMessage("hello")]);
    assert.deepEqual(planRepair(noCalls, foldSession(noCalls)), { inputs: [], notes: [] });
  });

  test("a missing result before later messages is not repairable", () => {
    const middle = commit([userMessage("go"), assistantMessage("", [call("c1", "read")]), userMessage("again")]);
    assert.throws(() => planRepair(middle, foldSession(middle)), {
      message: /cannot repair session: tool call c1 is missing a result before later messages/,
    });
    const thenAssistant = commit([assistantMessage("", [call("c1", "read")]), assistantMessage("done")]);
    assert.throws(() => planRepair(thenAssistant, foldSession(thenAssistant)), {
      message: /cannot repair session: tool call c1/,
    });
    const earlierDangling = commit([
      assistantMessage("", [call("c1", "read")]),
      assistantMessage("", [call("c2", "ls")]),
      toolResult("c2", "ok"),
    ]);
    assert.throws(() => planRepair(earlierDangling, foldSession(earlierDangling)), {
      message: /cannot repair session: tool call c1/,
    });
  });

  test("the repaired log folds to a complete history and repairs again to nothing", () => {
    const events = commit([userMessage("read it"), assistantMessage("", [call("c1", "read")])]);
    const plan = planRepair(events, foldSession(events));
    const healed = [...events, ...commit(plan.inputs, events.length)];
    const view = foldSession(healed);
    assert.deepEqual(view.messages.at(-1), {
      role: "tool",
      content: "Error: TOOL_OUTCOME_UNKNOWN: the turn was interrupted before read returned. Re-run it only if it is safe to repeat.",
      tool_call_id: "c1",
    });
    assert.deepEqual(planRepair(healed, view), { inputs: [], notes: [] });
  });

  test("a view that does not match the events is rejected", () => {
    const events = commit([assistantMessage("", [call("c1", "read")])]);
    const view = foldSession(events);
    view.messages.push({ role: "assistant", content: "later" });
    assert.throws(() => planRepair(events, view), { name: "TypeError", message: /view does not match events/ });
  });
});
