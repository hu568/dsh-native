import { describe, expect, test } from "nsh/test";
import { runLoop, trimHistory } from "../src/agent";
import type { AgentEvent, ChatResult, Message, StreamEvent, ToolCall } from "../src/model";

function call(id: string, name: string, args: string): ToolCall {
  return { id, type: "function", function: { name, arguments: args } };
}

/** A scripted model: each entry is one response, in order. */
function scripted(responses: ChatResult[]) {
  const seen: Message[][] = [];
  let index = 0;
  const chat = async (messages: Message[], _tools: unknown, onEvent: (e: StreamEvent) => void): Promise<ChatResult> => {
    seen.push(messages.map((m) => ({ ...m })));
    const next = responses[index];
    index += 1;
    if (next === undefined) throw new Error("the loop asked more often than scripted");
    if (next.content.length > 0) onEvent({ type: "text", text: next.content });
    return next;
  };
  return { chat, seen };
}

const noTools = { name: "noop", description: "", parameters: { type: "object" as const, properties: {} } };

describe("runLoop", () => {
  test("stops when the model calls no tool", async () => {
    const { chat } = scripted([{ content: "done", toolCalls: [] }]);
    const events: AgentEvent[] = [];
    const messages: Message[] = [{ role: "system", content: "s" }, { role: "user", content: "u" }];
    const result = await runLoop({
      messages,
      specs: [],
      runTool: async () => "",
      chat,
      maxSteps: 5,
      onEvent: (e) => events.push(e),
    });
    expect(result.reason).toBe("stop");
    expect(messages.map((m) => m.role)).toEqual(["system", "user", "assistant"]);
    expect(messages[2].content).toBe("done");
    expect(events.filter((e) => e.type === "text")).toHaveLength(1);
  });

  test("runs a call, answers it with a tool message, and asks again", async () => {
    const { chat, seen } = scripted([
      { content: "", toolCalls: [call("c1", "read", '{"path":"a.txt"}')] },
      { content: "all read", toolCalls: [] },
    ]);
    const messages: Message[] = [{ role: "user", content: "read a.txt" }];
    const result = await runLoop({
      messages,
      specs: [],
      runTool: async (name, args) => {
        expect(name).toBe("read");
        expect(args).toEqual({ path: "a.txt" });
        return "hello";
      },
      chat,
      maxSteps: 5,
      onEvent: () => {},
    });
    expect(result.reason).toBe("stop");
    expect(messages.map((m) => m.role)).toEqual(["user", "assistant", "tool", "assistant"]);
    expect(messages[2]).toMatchObject({ role: "tool", tool_call_id: "c1", content: "hello" });
    // The second request sees the tool result.
    expect(seen[1].at(-1)).toMatchObject({ role: "tool", content: "hello" });
  });

  test("a failing tool becomes an error result, not an exception", async () => {
    const { chat } = scripted([
      { content: "", toolCalls: [call("c1", "bash", '{"command":"boom"}')] },
      { content: "ok", toolCalls: [] },
    ]);
    const messages: Message[] = [{ role: "user", content: "go" }];
    const events: AgentEvent[] = [];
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
    expect(result.reason).toBe("stop");
    expect(messages[2]).toMatchObject({ role: "tool", tool_call_id: "c1", content: "Error: exit code 1" });
    const end = events.find((e) => e.type === "tool_end");
    expect(end).toMatchObject({ isError: true });
  });

  test("bad arguments are an error result too", async () => {
    const { chat } = scripted([
      { content: "", toolCalls: [call("c1", "read", "{oops")] },
      { content: "ok", toolCalls: [] },
    ]);
    const messages: Message[] = [{ role: "user", content: "go" }];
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
    expect(ran).toBe(false);
    expect(messages[2].role).toBe("tool");
    expect(messages[2].content.startsWith("Error: ")).toBe(true);
  });

  test("several calls in one turn each get their own result", async () => {
    const { chat } = scripted([
      { content: "", toolCalls: [call("c1", "read", "{}"), call("c2", "bash", "{}")] },
      { content: "done", toolCalls: [] },
    ]);
    const messages: Message[] = [{ role: "user", content: "go" }];
    const order: string[] = [];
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
    expect(order).toEqual(["read", "bash"]);
    expect(messages.slice(2, 4).map((m) => m.tool_call_id)).toEqual(["c1", "c2"]);
  });

  test("independent calls of one turn run together", async () => {
    const { chat } = scripted([
      { content: "", toolCalls: [call("c1", "read", "{}"), call("c2", "grep", "{}")] },
      { content: "done", toolCalls: [] },
    ]);
    const messages: Message[] = [{ role: "user", content: "go" }];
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
    expect(Date.now() - started).toBeLessThan(400);
    expect(messages.slice(2, 4).map((m) => m.tool_call_id)).toEqual(["c1", "c2"]);
  });

  test("gives up after maxSteps", async () => {
    const loopCall: ChatResult = { content: "", toolCalls: [call("c", "read", "{}")] };
    const { chat } = scripted([loopCall, loopCall, loopCall]);
    const messages: Message[] = [{ role: "user", content: "go" }];
    const result = await runLoop({
      messages,
      specs: [noTools] as never,
      runTool: async () => "again",
      chat,
      maxSteps: 3,
      onEvent: () => {},
    });
    expect(result.reason).toBe("max_steps");
  });
});

describe("trimHistory", () => {
  test("keeps the system message and never starts on a tool result", () => {
    const messages: Message[] = [
      { role: "system", content: "s" },
      { role: "user", content: "u1" },
      { role: "assistant", content: "", tool_calls: [call("c1", "read", "{}")] },
      { role: "tool", content: "r1", tool_call_id: "c1" },
      { role: "assistant", content: "", tool_calls: [call("c2", "read", "{}")] },
      { role: "tool", content: "r2", tool_call_id: "c2" },
    ];
    trimHistory(messages, 3);
    expect(messages[0].role).toBe("system");
    expect(messages[1].role).not.toBe("tool");
    expect(messages.length).toBeLessThanOrEqual(4);
  });

  test("leaves a short history alone", () => {
    const messages: Message[] = [{ role: "user", content: "u" }];
    trimHistory(messages, 10);
    expect(messages).toHaveLength(1);
  });
});