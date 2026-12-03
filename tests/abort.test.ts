import { host, mount, Storage, Text } from "nsh";
import { Agent } from "../src/agent";
import type { Transport } from "../src/client";
import { config } from "../src/config";
import type { AgentEvent } from "../src/model";
import { workdir } from "../src/paths";
import { processExec } from "../src/tools/exec";

// The opened Linux app can spawn; keep the test-only module out of its bundle.
const testModule: string = "nsh/test";

function chunk(payload: unknown): string {
  return "data: " + JSON.stringify(payload) + "\n\n";
}

async function execScenario() {
  const controller = new AbortController();
  const started = Date.now();
  const timer = setTimeout(() => controller.abort(), 100);
  const result = await processExec("sleep 5", workdir(), 0, controller.signal);
  clearTimeout(timer);
  return { elapsed: Date.now() - started, code: result.code };
}

async function agentScenario() {
  config.apiKey = "test-key";
  const response =
    chunk({
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index: 0,
                id: "call_1",
                type: "function",
                function: { name: "bash", arguments: '{"command":"sleep 5"}' },
              },
            ],
          },
        },
      ],
    }) + "data: [DONE]\n\n";
  let requests = 0;
  const transport: Transport = {
    async stream() {
      requests += 1;
      if (requests > 1) throw new Error("the model was requested again after abort");
      return (async function* () {
        yield response;
      })();
    },
  };
  const agent = new Agent("system", ".", { transport });
  const events: AgentEvent[] = [];
  const started = Date.now();
  const timer = setTimeout(() => agent.abort(), 100);
  await agent.run("go", (event) => events.push(event));
  clearTimeout(timer);
  return {
    elapsed: Date.now() - started,
    events,
    messages: agent.messages,
    requests,
  };
}

function mountScenario(run: () => Promise<unknown>): void {
  void run().then(
    (result) => Storage.setItem("result", JSON.stringify(result)),
    (error) => Storage.setItem("result", JSON.stringify({ error: String(error) })),
  );
  mount(() => Text({ children: "running" }));
}

async function scenario<T>(name: string): Promise<T> {
  const { open } = (await import(testModule)) as typeof import("nsh/test");
  const app = await open("./abort.test.ts", { platform: "linux", host: { params: { fixture: name } } });
  await app.waitUntil(() => app.storage().result !== undefined, { timeout: 5000 });
  return JSON.parse(app.storage().result) as T;
}

if (host.params.fixture === "exec") {
  mountScenario(execScenario);
} else if (host.params.fixture === "agent") {
  mountScenario(agentScenario);
} else {
  const { describe, expect, test } = (await import(testModule)) as typeof import("nsh/test");
  describe("aborting a running bash command", () => {
    test("processExec kills the child when its signal aborts", async () => {
      const result = await scenario<{ elapsed: number; code: number | null; error?: string }>("exec");
      expect(result.error).toBe(undefined);
      expect(result.elapsed).toBeLessThan(1000);
      expect(result.code).toBe(null);
    });

    test("Agent.abort stops the running tool and ends the turn", async () => {
      const result = await scenario<{
        elapsed: number;
        events: AgentEvent[];
        messages: { role: string; content: string }[];
        requests: number;
        error?: string;
      }>("agent");
      expect(result.error).toBe(undefined);
      expect(result.elapsed).toBeLessThan(1000);
      expect(result.events.at(-1)).toMatchObject({ type: "done", reason: "aborted" });
      const toolResult = result.messages.find((message) => message.role === "tool");
      expect(toolResult?.content.startsWith("exit code: signal")).toBe(true);
      expect(result.requests).toBe(1);
    });
  });
}
