/**
 * A minimal host: everything it touches comes from the public facade, which is
 * what `src/index.ts` promises a host can rely on. If this file ever needs a
 * deep import, the facade has a hole in it.
 */

import { expect, test } from "nsh/test";
import {
  Agent,
  config,
  createMemoryFs,
  createMemoryStore,
  specs,
  titleFor,
  titleSet,
  usageEvent,
} from "../src/index";
import type { AgentEvent, Message, Tool, ToolContext, Transport } from "../src/index";

/** One SSE chunk carrying `payload`. */
function chunk(payload: unknown): string {
  return "data: " + JSON.stringify(payload) + "\n\n";
}

/** A host tool: not one of the app's own, which is the point. */
const hostTool: Tool = {
  name: "host_tool",
  description: "A tool the host brought with it.",
  parameters: { type: "object", properties: {} },
  async run(_args: Record<string, unknown>, _ctx: ToolContext): Promise<string> {
    return "the host tool ran";
  },
};

test("a host runs one turn with only the public exports", async () => {
  // The key is the host's to hand over; nothing here reads a .env.
  config.apiKey = "host-key";
  const sent: Message[][] = [];
  const transport: Transport = {
    async stream(_url, _headers, body) {
      const parsed = JSON.parse(body) as { messages: Message[]; tools?: { function: { name: string } }[] };
      sent.push(parsed.messages);
      // The host's tool is the one the model sees. Two requests: a call, then an answer.
      const first = sent.length === 1;
      const payload = first
        ? chunk({
            choices: [
              {
                delta: {
                  tool_calls: [
                    { index: 0, id: "c1", type: "function", function: { name: "host_tool", arguments: "{}" } },
                  ],
                },
              },
            ],
          })
        : chunk({ choices: [{ delta: { content: "all done" }, finish_reason: "stop" }] });
      return (async function* () {
        yield payload + "data: [DONE]\n\n";
      })();
    },
  };

  const fs = createMemoryFs({ "/work/notes.txt": "host files\n" });
  const agent = new Agent("a host persona", "/work", {
    transport,
    tools: [hostTool],
    fs,
    systemFor: () => "a host persona, recomputed",
  });
  const events: AgentEvent[] = [];
  await agent.run("do the thing", (event) => events.push(event));

  // Two requests, and the host tool answered the first.
  expect(sent).toHaveLength(2);
  expect(sent[0].map((message) => message.role)).toEqual(["system", "user"]);
  expect(sent[1].map((message) => message.role)).toEqual(["system", "user", "assistant", "tool"]);
  expect(sent[1][3].content).toBe("the host tool ran");
  // The persona the host recomputes is the one that was sent.
  expect(sent[1][0].content).toBe("a host persona, recomputed");
  expect(events.at(-1)).toMatchObject({ type: "done", reason: "stop" });
});

test("the facade gives a host the declarations and the storage it needs", async () => {
  // Declarations for a host tool set, without reaching into src/tools.
  const declared = specs([hostTool]);
  expect(declared).toHaveLength(1);
  expect(declared[0].function.name).toBe("host_tool");

  // Sessions, in memory when the host has no directory of its own.
  const store = createMemoryStore();
  await store.save({ id: "one", title: "one", createdAt: 1, updatedAt: 1, messages: [{ role: "user", content: "hello" }] });
  expect((await store.list()).map((summary) => summary.id)).toEqual(["one"]);
  expect(titleFor([{ role: "user", content: "hello there" }])).toBe("hello there");
});

test("a host can reach the event log through the same store", async () => {
  const store = createMemoryStore();
  await store.save({ id: "one", title: "hello", createdAt: 1, updatedAt: 1, messages: [{ role: "user", content: "hello" }] });
  const opened = await store.open("one");
  expect(opened?.events.map((event) => event.type)).toEqual(["user/message"]);
  await store.append("one", [usageEvent(3, 4), titleSet("renamed")]);
  const loaded = await store.load("one");
  expect(loaded?.title).toBe("renamed");
  expect(loaded?.usage).toEqual({ promptTokens: 3, completionTokens: 4 });
});