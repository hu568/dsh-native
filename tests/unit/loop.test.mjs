/**
 * The loop, scripted: no network, no tools, just the contract it keeps with
 * whoever injected `chat` and `runTool`.
 *
 * These files are `.mjs` on purpose: Node's type stripping only covers
 * `.ts`/`.tsx`, and `nsh test` must not pick the migrated cases up.
 * Run: `npm run test:unit`.
 */

import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { runLoop, trimHistory } from "../../src/agent.ts";

function call(id, name, args) {
  return { id, type: "function", function: { name, arguments: args } };
}

/** A scripted model: each entry is one response, in order. */
function scripted(responses) {
  const seen = [];
  let index = 0;
  const chat = async (messages, _tools, onEvent) => {
    seen.push(messages.map((m) => ({ ...m })));
    const next = responses[index];
    index += 1;
    if (next === undefined) throw new Error("the loop asked more often than scripted");
    if (next.content.length > 0) onEvent({ type: "text", text: next.content });
    return next;
  };
  return { chat, seen };
}

const noTools = { name: "noop", description: "", parameters: { type: "object", properties: {} } };

describe("runLoop", () => {
  test("stops when the model calls no tool", async () => {
    const { chat } = scripted([{ content: "done", toolCalls: [] }]);
    const events = [];
    const messages = [{ role: "system", content: "s" }, { role: "user", content: "u" }];
    const result = await runLoop({
      messages,
      specs: [],
      runTool: async () => "",
      chat,
      maxSteps: 5,
      onEvent: (e) => events.push(e),
    });
    assert.equal(result.reason, "stop");
    assert.deepEqual(messages.map((m) => m.role), ["system", "user", "assistant"]);
    assert.equal(messages[2].content, "done");
    assert.equal(events.filter((e) => e.type === "text").length, 1);
  });

  test("runs a call, answers it with a tool message, and asks again", async () => {
    const { chat, seen } = scripted([
      { content: "", toolCalls: [call("c1", "read", '{"path":"a.txt"}')] },
      { content: "all read", toolCalls: [] },
    ]);
    const messages = [{ role: "user", content: "read a.txt" }];
    const result = await runLoop({
      messages,
      specs: [],
      runTool: async (name, args) => {
        assert.equal(name, "read");
        assert.deepEqual(args, { path: "a.txt" });
        return "hello";
      },
      chat,
      maxSteps: 5,
      onEvent: () => {},
    });
    assert.equal(result.reason, "stop");
    assert.deepEqual(messages.map((m) => m.role), ["user", "assistant", "tool", "assistant"]);
    assert.equal(messages[2].role, "tool");
    assert.equal(messages[2].tool_call_id, "c1");
    assert.equal(messages[2].content, "hello");
    // The second request sees the tool result.
    assert.equal(seen[1].at(-1).role, "tool");
    assert.equal(seen[1].at(-1).content, "hello");
  });

  test("a failing tool becomes an error result, not an exception", async () => {
    const { chat } = scripted([
      { content: "", toolCalls: [call("c1", "bash", '{"command":"boom"}')] },
      { content: "ok", toolCalls: [] },
    ]);
    const messages = [{ role: "user", content: "go" }];
    const events = [];
    const result = await runLoop({
      messages,
      specs: [],
      runTool: async () => {
        throw new Error("exit code 1");
      },
      chat,
      maxSteps: 5,
      onEvent: (e) => events.push(e),
    });
    assert.equal(result.reason, "stop");
    assert.equal(messages[2].role, "tool");
    assert.equal(messages[2].tool_call_id, "c1");
    assert.equal(messages[2].content, "Error: exit code 1");
    const end = events.find((e) => e.type === "tool_end");
    assert.equal(end?.isError, true);
  });

  test("bad arguments are an error result too", async () => {
    const { chat } = scripted([
      { content: "", toolCalls: [call("c1", "read", "{oops")] },
      { content: "ok", toolCalls: [] },
    ]);
    const messages = [{ role: "user", content: "go" }];
    let ran = false;
    await runLoop({
      messages,
      specs: [],
      runTool: async () => {
        ran = true;
        return "";
      },
      chat,
      maxSteps: 5,
      onEvent: () => {},
    });
    assert.equal(ran, false);
    assert.equal(messages[2].role, "tool");
    assert.ok(messages[2].content.startsWith("Error: "));
  });

  test("several calls in one turn each get their own result", async () => {
    const { chat } = scripted([
      { content: "", toolCalls: [call("c1", "read", "{}"), call("c2", "bash", "{}")] },
      { content: "done", toolCalls: [] },
    ]);
    const messages = [{ role: "user", content: "go" }];
    const order = [];
    await runLoop({
      messages,
      specs: [],
      runTool: async (name) => {
        order.push(name);
        return name + "-result";
      },
      chat,
      maxSteps: 5,
      onEvent: () => {},
    });
    assert.deepEqual(order, ["read", "bash"]);
    assert.deepEqual(messages.slice(2, 4).map((m) => m.tool_call_id), ["c1", "c2"]);
  });

  test("independent calls of one turn run together", async () => {
    const { chat } = scripted([
      { content: "", toolCalls: [call("c1", "read", "{}"), call("c2", "grep", "{}")] },
      { content: "done", toolCalls: [] },
    ]);
    const messages = [{ role: "user", content: "go" }];
    const started = Date.now();
    await runLoop({
      messages,
      specs: [],
      runTool: async () => {
        await new Promise((resolve) => setTimeout(resolve, 200));
        return "ok";
      },
      chat,
      maxSteps: 5,
      onEvent: () => {},
    });
    assert.ok(Date.now() - started < 400);
    assert.deepEqual(messages.slice(2, 4).map((m) => m.tool_call_id), ["c1", "c2"]);
  });

  test("gives up after maxSteps", async () => {
    const loopCall = { content: "", toolCalls: [call("c", "read", "{}")] };
    const { chat } = scripted([loopCall, loopCall, loopCall]);
    const messages = [{ role: "user", content: "go" }];
    const result = await runLoop({
      messages,
      specs: [noTools],
      runTool: async () => "again",
      chat,
      maxSteps: 3,
      onEvent: () => {},
    });
    assert.equal(result.reason, "max_steps");
  });
});

describe("trimHistory", () => {
  test("keeps the system message and never starts on a tool result", () => {
    const messages = [
      { role: "system", content: "s" },
      { role: "user", content: "u1" },
      { role: "assistant", content: "", tool_calls: [call("c1", "read", "{}")] },
      { role: "tool", content: "r1", tool_call_id: "c1" },
      { role: "assistant", content: "", tool_calls: [call("c2", "read", "{}")] },
      { role: "tool", content: "r2", tool_call_id: "c2" },
    ];
    trimHistory(messages, 3);
    assert.equal(messages[0].role, "system");
    assert.notEqual(messages[1].role, "tool");
    assert.ok(messages.length <= 4);
  });

  test("leaves a short history alone", () => {
    const messages = [{ role: "user", content: "u" }];
    trimHistory(messages, 10);
    assert.equal(messages.length, 1);
  });
});
