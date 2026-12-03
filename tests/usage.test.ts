import { expect, test } from "nsh/test";
import { Agent } from "../src/agent";
import type { Transport } from "../src/client";
import { config } from "../src/config";
import type { AgentEvent } from "../src/model";

function chunk(payload: unknown): string {
  return "data: " + JSON.stringify(payload) + "\n\n";
}

function body(parts: string[], prompt: number, completion: number): string {
  return (
    parts.join("") +
    chunk({ choices: [], usage: { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion } }) +
    "data: [DONE]\n\n"
  );
}

test("usage adds up over the requests of a turn", async () => {
  config.apiKey = "test-key";
  const callChunk = chunk({
    choices: [
      {
        delta: {
          tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "nope", arguments: "{}" } }],
        },
      },
    ],
  });
  const bodies = [body([callChunk], 100, 10), body([chunk({ choices: [{ delta: { content: "done" }, finish_reason: "stop" }] })], 200, 20)];
  let request = 0;
  const transport: Transport = {
    async stream() {
      const text = bodies[request];
      request += 1;
      return (async function* () {
        yield text;
      })();
    },
  };
  const agent = new Agent("s", "/tmp", { transport });
  const events: AgentEvent[] = [];
  await agent.run("go", (event) => events.push(event));
  expect(request).toBe(2);
  expect(agent.usage).toEqual({ promptTokens: 300, completionTokens: 30 });
  expect(agent.totalTokens).toBe(330);
  expect(events.at(-1)).toMatchObject({ type: "done", reason: "stop" });

  agent.reset();
  expect(agent.totalTokens).toBe(0);
});
