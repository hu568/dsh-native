import { describe, expect, test } from "nsh/test";
import { parseDelta, SseParser } from "../src/sse";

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

  test("drops [DONE] and comments", () => {
    const parser = new SseParser();
    expect(parser.push(": keep-alive\n\ndata: [DONE]\n\n")).toEqual([]);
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

  test("ignores a malformed payload", () => {
    expect(parseDelta("{not json")).toBeNull();
    expect(parseDelta(JSON.stringify({ choices: [] }))).toBeNull();
  });
});
