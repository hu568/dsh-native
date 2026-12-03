import { describe, expect, test } from "nsh/test";
import { parseDelta, parseUsage, SseParser } from "../src/sse";

describe("SseParser", () => {
  test("splits data lines out of chunks", () => {
    const parser = new SseParser();
    expect(parser.push("data: a\n\ndata: b\n\n")).toEqual(["a", "b"]);
  });

  test("keeps an incomplete line for the next chunk", () => {
    const parser = new SseParser();
    expect(parser.push("data: he")).toEqual([]);
    expect(parser.push("llo\n\n")).toEqual(["hello"]);
  });

  test("drops [DONE] and comments, and notes the end", () => {
    const parser = new SseParser();
    expect(parser.push(": keep-alive\n\ndata: [DONE]\n\n")).toEqual([]);
    expect(parser.done).toBe(true);
  });

  test("notes [DONE] in the last line without a newline", () => {
    const parser = new SseParser();
    parser.push("data: [DONE]");
    expect(parser.flush()).toEqual([]);
    expect(parser.done).toBe(true);
  });

  test("flushes a last line without a newline", () => {
    const parser = new SseParser();
    parser.push("data: tail");
    expect(parser.flush()).toEqual(["tail"]);
  });
});

describe("parseDelta", () => {
  test("reads content", () => {
    const delta = parseDelta(JSON.stringify({ choices: [{ delta: { content: "hi" } }] }));
    expect(delta).toEqual({ content: "hi", toolCalls: [] });
  });

  test("reads a tool call piece", () => {
    const delta = parseDelta(
      JSON.stringify({
        choices: [
          { delta: { tool_calls: [{ index: 0, id: "call_1", function: { name: "bash", arguments: '{"a"' } }] } },
        ],
      }),
    );
    expect(delta).toEqual({
      content: "",
      toolCalls: [{ index: 0, id: "call_1", name: "bash", arguments: '{"a"' }],
    });
  });

  test("reads the top-level usage of a last chunk", () => {
    const usage = parseUsage(
      JSON.stringify({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }),
    );
    expect(usage).toEqual({ promptTokens: 10, completionTokens: 5 });
    expect(parseUsage(JSON.stringify({ choices: [] }))).toBeNull();
  });

  test("ignores a malformed payload", () => {
    expect(parseDelta("{not json")).toBeNull();
    expect(parseDelta(JSON.stringify({ choices: [] }))).toBeNull();
  });
});
