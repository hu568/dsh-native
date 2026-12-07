/**
 * What an `Agent` takes from its host: the tool set, the system message, the
 * file system, and a conversation it takes over. None of it touches `nsh`, so
 * all of it runs here.
 */

import { expect, test } from "nsh/test";
import { Agent } from "../src/agent";
import type { Transport } from "../src/client";
import { config } from "../src/config";
import { createMemoryFs } from "../src/fs";
import type { AgentEvent, Message } from "../src/model";
import { tools as codingTools } from "../src/tools";
import type { Tool, ToolContext } from "../src/tools/types";

/** One SSE chunk carrying `payload`. */
function chunk(payload: unknown): string {
  return "data: " + JSON.stringify(payload) + "\n\n";
}

/** The end of every well-formed stream. */
const DONE = "data: [DONE]\n\n";

/** A chunk in which the model asks for `calls`. */
function callChunk(calls: { id: string; name: string; arguments: string }[]): string {
  return chunk({
    choices: [
      {
        delta: {
          tool_calls: calls.map((entry, index) => ({
            index,
            id: entry.id,
            type: "function",
            function: { name: entry.name, arguments: entry.arguments },
          })),
        },
      },
    ],
  });
}

/** A chunk in which the model answers `text`. */
function textChunk(text: string): string {
  return chunk({ choices: [{ delta: { content: text }, finish_reason: "stop" }] });
}

/** A transport that answers each request with the next scripted body. */
function scripted(bodies: string[]): { transport: Transport; asked: () => number } {
  let request = 0;
  return {
    transport: {
      async stream() {
        const text = (bodies[request] ?? textChunk("done")) + DONE;
        request += 1;
        return (async function* () {
          yield text;
        })();
      },
    },
    asked: () => request,
  };
}

/** A model-visible tool that records the calls it got. */
function spyTool(name: string): { tool: Tool; calls: { args: Record<string, unknown>; ctx: ToolContext }[] } {
  const calls: { args: Record<string, unknown>; ctx: ToolContext }[] = [];
  return {
    calls,
    tool: {
      name,
      description: "A tool that only this test offers.",
      parameters: { type: "object", properties: { note: { type: "string", description: "Anything." } } },
      async run(args: Record<string, unknown>, ctx: ToolContext): Promise<string> {
        calls.push({ args, ctx });
        return name + " ran";
      },
    },
  };
}

test("an agent offers the tools it was given, and no others", async () => {
  config.apiKey = "test-key";
  const spy = spyTool("only_mine");
  const { transport, asked } = scripted([
    callChunk([{ id: "c1", name: "only_mine", arguments: '{"note":"hi"}' }]),
    textChunk("done"),
  ]);
  const agent = new Agent("s", "/tmp", { transport, tools: [spy.tool] });
  const events: AgentEvent[] = [];
  await agent.run("go", (event) => events.push(event));

  expect(asked()).toBe(2);
  expect(spy.calls).toHaveLength(1);
  expect(spy.calls[0].args).toEqual({ note: "hi" });
  // The app's own registry is not offered: the injected set replaces it.
  expect(codingTools.map((tool) => tool.name)).not.toContain("only_mine");
  const ended = events.filter((event) => event.type === "tool_end");
  expect(ended[0]).toMatchObject({ name: "only_mine", text: "only_mine ran", isError: false });
});

test("a tool the agent was not given is an error result, not a crash", async () => {
  config.apiKey = "test-key";
  const { transport } = scripted([
    callChunk([{ id: "c1", name: "bash", arguments: '{"command":"true"}' }]),
    textChunk("done"),
  ]);
  const agent = new Agent("s", "/tmp", { transport, tools: [] });
  const events: AgentEvent[] = [];
  await agent.run("go", (event) => events.push(event));
  const toolEnd = events.find((event) => event.type === "tool_end");
  expect(toolEnd).toMatchObject({ isError: true });
  expect(String((toolEnd as { text?: string }).text).startsWith("Error: ")).toBe(true);
});

test("the injected file system is the one the tools touch", async () => {
  config.apiKey = "test-key";
  const fs = createMemoryFs({ "/work/a.txt": "hello\n" });
  const spy = spyTool("touch");
  const { transport } = scripted([callChunk([{ id: "c1", name: "touch", arguments: "{}" }]), textChunk("done")]);
  const agent = new Agent("s", "/work", { transport, tools: [spy.tool], fs });
  await agent.run("go", () => {});
  expect(spy.calls[0].ctx.fs).toBe(fs);
  expect(spy.calls[0].ctx.cwd).toBe("/work");
});

test("systemFor is asked again before every request of a turn", async () => {
  config.apiKey = "test-key";
  const prompts: string[] = [];
  const { transport, asked } = scripted([
    callChunk([{ id: "c1", name: "noop", arguments: "{}" }]),
    textChunk("done"),
  ]);
  const noop: Tool = {
    name: "noop",
    description: "Does nothing.",
    parameters: { type: "object", properties: {} },
    async run(): Promise<string> {
      return "ok";
    },
  };
  const agent = new Agent("first", "/tmp", {
    transport,
    tools: [noop],
    systemFor: (messages) => {
      prompts.push("step " + prompts.length + " over " + messages.length + " messages");
      return "persona " + prompts.length;
    },
  });
  expect(agent.messages[0].content).toBe("persona 1");
  await agent.run("go", () => {});
  expect(asked()).toBe(2);
  // Once at construction, then once per request.
  expect(prompts).toHaveLength(3);
  expect(agent.messages[0].role).toBe("system");
  expect(agent.messages[0].content).toBe("persona 3");
});

test("resume takes over a saved history and continues from it", async () => {
  config.apiKey = "test-key";
  const history: Message[] = [
    { role: "system", content: "the stored persona" },
    { role: "user", content: "first question" },
    { role: "assistant", content: "first answer" },
  ];
  const { transport } = scripted([textChunk("second answer")]);
  const agent = new Agent("the current persona", "/tmp", { transport });
  agent.resume(history);
  expect(agent.messages.map((message) => message.role)).toEqual(["system", "user", "assistant"]);
  // The stored system message is replaced: the persona is this agent's.
  expect(agent.messages[0].content).toBe("the current persona");

  await agent.run("second question", () => {});
  expect(agent.messages.map((message) => message.content)).toEqual([
    "the current persona",
    "first question",
    "first answer",
    "second question",
    "second answer",
  ]);
});

test("resume restores the usage a saved session had recorded", async () => {
  config.apiKey = "test-key";
  const { transport } = scripted([textChunk("done")]);
  const agent = new Agent("s", "/tmp", { transport });
  agent.resume([{ role: "user", content: "u" }], { promptTokens: 120, completionTokens: 45 });
  expect(agent.totalTokens).toBe(165);
  await agent.run("more", () => {});
  expect(agent.usage).toEqual({ promptTokens: 120, completionTokens: 45 });
  agent.reset();
  expect(agent.totalTokens).toBe(0);
});

test("resume keeps tool exchanges paired, and reset drops the history", async () => {
  config.apiKey = "test-key";
  const saved: Message[] = [
    { role: "user", content: "u1" },
    { role: "assistant", content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "x", arguments: "{}" } }] },
    { role: "tool", content: "t1", tool_call_id: "c1" },
    { role: "assistant", content: "a1" },
  ];
  const { transport } = scripted([textChunk("a2")]);
  const agent = new Agent("s", "/tmp", { transport });
  agent.resume(saved);
  // The system message is ours; the stored exchange follows it, still paired.
  expect(agent.messages).toHaveLength(5);
  expect(agent.messages[0].role).toBe("system");
  expect(agent.messages[2].tool_calls?.[0].id).toBe("c1");
  expect(agent.messages[3].tool_call_id).toBe("c1");

  agent.reset();
  expect(agent.messages).toHaveLength(1);
  expect(agent.messages[0].role).toBe("system");
  expect(agent.totalTokens).toBe(0);
});

test("a resumed conversation is what the model is sent", async () => {
  config.apiKey = "test-key";
  const sent: Message[][] = [];
  const transport: Transport = {
    async stream(_url, _headers, body) {
      const parsed = JSON.parse(body) as { messages: Message[] };
      sent.push(parsed.messages);
      return (async function* () {
        yield textChunk("ok") + DONE;
      })();
    },
  };
  const agent = new Agent("s", "/tmp", { transport });
  agent.resume([{ role: "user", content: "remember me" }, { role: "assistant", content: "yes" }]);
  await agent.run("go on", () => {});
  expect(sent).toHaveLength(1);
  expect(sent[0].map((message) => message.content)).toEqual(["s", "remember me", "yes", "go on"]);
});
