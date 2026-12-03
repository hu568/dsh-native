import { describe, expect, test } from "nsh/test";
import { chat } from "../src/client";
import type { Transport } from "../src/client";
import { config } from "../src/config";
import type { Message } from "../src/model";

const messages: Message[] = [{ role: "user", content: "hi" }];

function chunk(payload: unknown): string {
  return "data: " + JSON.stringify(payload) + "\n\n";
}

/** A complete streamed answer, [DONE] included. */
function answer(text: string): string {
  return chunk({ choices: [{ delta: { content: text }, finish_reason: "stop" }] }) + "data: [DONE]\n\n";
}

function failed(status: number): Error {
  const err = new Error(status + " failed");
  (err as Error & { status?: number }).status = status;
  return err;
}

function quick(): void {
  config.apiKey = "test-key";
  config.retryLimit = 2;
  config.retryDelayMs = 1;
}

/** One attempt's body, from a script of them; a thrown value is that attempt's failure. */
function scripted(steps: ((() => AsyncIterable<string>) | Error)[]): { transport: Transport; calls: () => number } {
  let calls = 0;
  const transport: Transport = {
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

function streamOf(text: string): () => AsyncIterable<string> {
  return async function* () {
    yield answer(text);
  };
}

describe("chat retries", () => {
  test("a 500 is retried and the second answer wins", async () => {
    const before = { limit: config.retryLimit, delay: config.retryDelayMs, key: config.apiKey };
    quick();
    try {
      const { transport, calls } = scripted([failed(500), streamOf("recovered")]);
      const result = await chat(messages, [], () => {}, undefined, transport);
      expect(calls()).toBe(2);
      expect(result.content).toBe("recovered");
    } finally {
      config.apiKey = before.key;
      config.retryLimit = before.limit;
      config.retryDelayMs = before.delay;
    }
  });

  test("a 401 is not retried", async () => {
    const before = { limit: config.retryLimit, delay: config.retryDelayMs, key: config.apiKey };
    quick();
    try {
      const { transport, calls } = scripted([failed(401)]);
      await expect(chat(messages, [], () => {}, undefined, transport)).rejects.toThrow("401");
      expect(calls()).toBe(1);
    } finally {
      config.apiKey = before.key;
      config.retryLimit = before.limit;
      config.retryDelayMs = before.delay;
    }
  });

  test("text already streamed is not repeated", async () => {
    const before = { limit: config.retryLimit, delay: config.retryDelayMs, key: config.apiKey };
    quick();
    try {
      const { transport, calls } = scripted([
        async function* () {
          yield chunk({ choices: [{ delta: { content: "half" } }] });
          throw failed(500);
        },
      ]);
      const seen: string[] = [];
      await expect(chat(messages, [], (event) => { if (event.text) seen.push(event.text); }, undefined, transport)).rejects.toThrow();
      expect(calls()).toBe(1);
      expect(seen.join("")).toBe("half");
    } finally {
      config.apiKey = before.key;
      config.retryLimit = before.limit;
      config.retryDelayMs = before.delay;
    }
  });
});
