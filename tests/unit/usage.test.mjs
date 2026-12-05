/**
 * Usage accounting: the tokens the endpoint reported accumulate over the
 * requests of a turn, and `reset` forgets them.
 *
 * Run: `npm run test:unit`.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { Agent } from "../../src/agent.ts";
import { config } from "../../src/config.ts";

function chunk(payload) {
  return "data: " + JSON.stringify(payload) + "\n\n";
}

function body(parts, prompt, completion) {
  return (
    parts.join("") +
    chunk({ choices: [], usage: { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion } }) +
    "data: [DONE]\n\n"
  );
}

test("usage adds up over the requests of a turn", async () => {
  const before = config.apiKey;
  config.apiKey = "test-key";
  try {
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
    const transport = {
      async stream() {
        const text = bodies[request];
        request += 1;
        return (async function* () {
          yield text;
        })();
      },
    };
    const agent = new Agent("s", "/tmp", { transport });
    const events = [];
    await agent.run("go", (event) => events.push(event));
    assert.equal(request, 2);
    assert.deepEqual(agent.usage, { promptTokens: 300, completionTokens: 30 });
    assert.equal(agent.totalTokens, 330);
    assert.equal(events.at(-1).type, "done");
    assert.equal(events.at(-1).reason, "stop");

    agent.reset();
    assert.equal(agent.totalTokens, 0);
  } finally {
    config.apiKey = before;
  }
});
