import { expect, test } from "nsh/test";
import { open } from "nsh/test";

/**
 * A streamed answer must arrive whole: the transcript keeps every token that
 * came before the last one, not just the first one it received.
 */
const parts = ["Hel", "lo, ", "this ", "arrived ", "in ", "pieces."];

const stream =
  parts.map((piece) => "data: " + JSON.stringify({ choices: [{ delta: { content: piece } }] }) + "\n\n").join("") +
  "data: [DONE]\n\n";

test("every streamed token reaches the screen", async () => {
  const app = await open("./fixture.tsx", {
    platform: "linux",
    network: {
      "POST https://api.deepseek.com/chat/completions": {
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body: stream,
      },
    },
  });
  await app.type("prompt", "say hello");
  await app.submit("prompt");
  await app.waitUntil(() => app.texts().some((t) => t.includes("pieces.")), { timeout: 10000 });
  const texts = app.texts().join("\n");
  expect(texts).toContain("Hello, this arrived in pieces.");
}, 30000);

test("a streamed tool call shows its result and the answer after it", async () => {
  const call = {
    id: "call_1",
    index: 0,
    type: "function",
    function: { name: "bash", arguments: '{"command":"echo hi"}' },
  };
  const body =
    "data: " + JSON.stringify({ choices: [{ delta: { tool_calls: [call] } }] }) + "\n\n" +
    "data: " + JSON.stringify({ choices: [{ delta: { content: "Ran " }, finish_reason: null }] }) + "\n\n" +
    "data: " + JSON.stringify({ choices: [{ delta: { content: "it." }, finish_reason: "stop" }] }) + "\n\n" +
    "data: [DONE]\n\n";
  const app = await open("./fixture.tsx", {
    platform: "linux",
    network: {
      "POST https://api.deepseek.com/chat/completions": {
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body,
      },
    },
  });
  await app.type("prompt", "run hi");
  await app.submit("prompt");
  await app.waitUntil(() => app.texts().some((t) => t.includes("Ran it.")), { timeout: 15000 });
  const texts = app.texts().join("\n");
  expect(texts).toContain("bash");
  expect(texts).toContain("Ran it.");
}, 30000);
test("the header counts the tokens the endpoint reported", async () => {
  const body =
    "data: " + JSON.stringify({ choices: [{ delta: { content: "hi" }, finish_reason: "stop" }] }) + "\n\n" +
    "data: " + JSON.stringify({ choices: [], usage: { prompt_tokens: 10000, completion_tokens: 2300, total_tokens: 12300 } }) + "\n\n" +
    "data: [DONE]\n\n";
  const app = await open("./fixture.tsx", {
    platform: "linux",
    network: {
      "POST https://api.deepseek.com/chat/completions": {
        status: 200,
        headers: { "content-type": "text/event-stream" },
        body,
      },
    },
  });
  await app.type("prompt", "count");
  await app.submit("prompt");
  await app.waitUntil(() => app.texts().some((text) => text.includes("12.3k tok")), { timeout: 10000 });
  expect(app.texts().join("\n")).toContain("12.3k tok");
}, 30000);
