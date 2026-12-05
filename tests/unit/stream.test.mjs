/**
 * `readStream` fed an AsyncIterable directly: no fetch, no engine, just the
 * assembly of one assistant message out of SSE chunks.
 *
 * Run: `npm run test:unit`.
 */

import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { readStream } from "../../src/client.ts";

function chunk(payload) {
  return "data: " + JSON.stringify(payload) + "\n\n";
}

function chunksOf(parts) {
  return (async function* () {
    for (const part of parts) yield part;
  })();
}

describe("readStream", () => {
  test("keeps every streamed token, in order", async () => {
    const parts = ["Hel", "lo, ", "this ", "arrived ", "in ", "pieces."];
    const stream = chunksOf(parts.map((piece) => chunk({ choices: [{ delta: { content: piece } }] })).concat("data: [DONE]\n\n"));
    const seen = [];
    const result = await readStream(stream, (event) => {
      if (event.type === "text") seen.push(event.text);
    });
    assert.equal(result.content, "Hello, this arrived in pieces.");
    assert.equal(seen.join(""), "Hello, this arrived in pieces.");
    assert.deepEqual(result.toolCalls, []);
  });

  test("a token split across chunks is still one token", async () => {
    const text = chunk({ choices: [{ delta: { content: "whole" } }] });
    const stream = chunksOf([text.slice(0, 12), text.slice(12), "data: [DONE]\n\n"]);
    const result = await readStream(stream, () => {});
    assert.equal(result.content, "whole");
  });

  test("assembles a tool call out of its pieces, in index order", async () => {
    const text =
      chunk({ choices: [{ delta: { tool_calls: [{ index: 1, id: "c2", function: { name: "bash", arguments: '{"command":' } }] } }] }) +
      chunk({ choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "read", arguments: "{}" } }] } }] }) +
      chunk({ choices: [{ delta: { tool_calls: [{ index: 1, function: { arguments: '"echo hi"}' } }] } }] }) +
      "data: [DONE]\n\n";
    const announced = [];
    const result = await readStream(chunksOf([text]), (event) => {
      if (event.type === "tool") announced.push(event.call.id);
    });
    assert.deepEqual(result.toolCalls.map((call) => call.id), ["c1", "c2"]);
    const bash = result.toolCalls[1];
    assert.equal(bash.function.name, "bash");
    assert.equal(bash.function.arguments, '{"command":"echo hi"}');
    assert.deepEqual(announced, ["c1", "c2"]);
  });

  test("a stream without [DONE] is an EOF error", async () => {
    const stream = chunksOf([chunk({ choices: [{ delta: { content: "a" } }] })]);
    await assert.rejects(readStream(stream, () => {}), /stream ended before \[DONE\]/);
  });

  test("reports the usage of the last chunk", async () => {
    const text =
      chunk({ choices: [{ delta: { content: "hi" }, finish_reason: "stop" }] }) +
      chunk({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } }) +
      "data: [DONE]\n\n";
    const result = await readStream(chunksOf([text]), () => {});
    assert.deepEqual(result.usage, { promptTokens: 10, completionTokens: 2 });
  });
});
