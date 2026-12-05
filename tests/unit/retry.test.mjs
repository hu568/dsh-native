/**
 * Request-level retries: a 5xx is repeated, a 401 is not, and text already
 * streamed is never repeated.
 *
 * Run: `npm run test:unit`.
 */

import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { chat } from "../../src/client.ts";
import { config } from "../../src/config.ts";

const messages = [{ role: "user", content: "hi" }];

function chunk(payload) {
  return "data: " + JSON.stringify(payload) + "\n\n";
}

/** A complete streamed answer, [DONE] included. */
function answer(text) {
  return chunk({ choices: [{ delta: { content: text }, finish_reason: "stop" }] }) + "data: [DONE]\n\n";
}

function failed(status) {
  const err = new Error(status + " failed");
  err.status = status;
  return err;
}

function quick() {
  config.apiKey = "test-key";
  config.retryLimit = 2;
  config.retryDelayMs = 1;
}

/** One attempt's body, from a script of them; a thrown Error is that attempt's failure. */
function scripted(steps) {
  let calls = 0;
  const transport = {
    async stream() {
      const step = steps[calls];
      calls += 1;
      if (step instanceof Error) throw step;
      if (step === undefined) throw new Error("more requests than scripted");
      return step();
    },
  };
  return { transport, calls: () => calls };
}

function streamOf(text) {
  return async function* () {
    yield answer(text);
  };
}

/** Runs `body` with the retry knobs replaced, then puts them back. */
async function withQuickConfig(body) {
  const before = { limit: config.retryLimit, delay: config.retryDelayMs, key: config.apiKey };
  quick();
  try {
    await body();
  } finally {
    config.apiKey = before.key;
    config.retryLimit = before.limit;
    config.retryDelayMs = before.delay;
  }
}

describe("chat retries", () => {
  test("a 500 is retried and the second answer wins", async () => {
    await withQuickConfig(async () => {
      const { transport, calls } = scripted([failed(500), streamOf("recovered")]);
      const result = await chat(messages, [], () => {}, undefined, transport);
      assert.equal(calls(), 2);
      assert.equal(result.content, "recovered");
    });
  });

  test("a 401 is not retried", async () => {
    await withQuickConfig(async () => {
      const { transport, calls } = scripted([failed(401)]);
      await assert.rejects(chat(messages, [], () => {}, undefined, transport), /401/);
      assert.equal(calls(), 1);
    });
  });

  test("text already streamed is not repeated", async () => {
    await withQuickConfig(async () => {
      const { transport, calls } = scripted([
        async function* () {
          yield chunk({ choices: [{ delta: { content: "half" } }] });
          throw failed(500);
        },
      ]);
      const seen = [];
      await assert.rejects(
        chat(messages, [], (event) => {
          if (event.text) seen.push(event.text);
        }, undefined, transport),
      );
      assert.equal(calls(), 1);
      assert.equal(seen.join(""), "half");
    });
  });
});
