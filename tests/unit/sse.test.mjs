/**
 * The kernel's pure logic, in Node's own runner: no engine, no rendering.
 *
 * Why not `nsh test`: this layer is about SSE parsing, the loop and history
 * trimming — none of it needs a host. Keeping it here keeps the kernel's
 * "does not depend on nsh" identity. Run: `npm run test:unit`.
 */

import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { parseDelta, parseUsage, SseParser } from "../../src/sse.ts";

describe("SseParser", () => {
  test("splits data lines out of chunks", () => {
    const parser = new SseParser();
    assert.deepEqual(parser.push("data: a\n\ndata: b\n\n"), ["a", "b"]);
  });

  test("keeps an incomplete line for the next chunk", () => {
    const parser = new SseParser();
    assert.deepEqual(parser.push("data: he"), []);
    assert.deepEqual(parser.push("llo\n\n"), ["hello"]);
  });

  test("drops [DONE] and comments, and notes the end", () => {
    const parser = new SseParser();
    assert.deepEqual(parser.push(": keep-alive\n\ndata: [DONE]\n\n"), []);
    assert.equal(parser.done, true);
  });

  test("notes [DONE] in the last line without a newline", () => {
    const parser = new SseParser();
    parser.push("data: [DONE]");
    assert.deepEqual(parser.flush(), []);
    assert.equal(parser.done, true);
  });

  test("flushes a last line without a newline", () => {
    const parser = new SseParser();
    parser.push("data: tail");
    assert.deepEqual(parser.flush(), ["tail"]);
  });
});

describe("parseDelta", () => {
  test("reads content", () => {
    const delta = parseDelta(JSON.stringify({ choices: [{ delta: { content: "hi" } }] }));
    assert.deepEqual(delta, { content: "hi", toolCalls: [] });
  });

  test("reads a tool call piece", () => {
    const delta = parseDelta(
      JSON.stringify({
        choices: [
          { delta: { tool_calls: [{ index: 0, id: "call_1", function: { name: "bash", arguments: '{"a"' } }] } },
        ],
      }),
    );
    assert.deepEqual(delta, {
      content: "",
      toolCalls: [{ index: 0, id: "call_1", name: "bash", arguments: '{"a"' }],
    });
  });

  test("ignores a malformed payload", () => {
    assert.equal(parseDelta("{not json"), null);
    assert.equal(parseDelta(JSON.stringify({ choices: [] })), null);
  });
});

describe("parseUsage", () => {
  test("reads the top-level usage of a last chunk", () => {
    const usage = parseUsage(
      JSON.stringify({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }),
    );
    assert.deepEqual(usage, { promptTokens: 10, completionTokens: 5 });
    assert.equal(parseUsage(JSON.stringify({ choices: [] })), null);
  });
});
