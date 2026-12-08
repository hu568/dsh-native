import { host, mount, Storage, Text } from "nsh";
import { Agent } from "../src/agent";
import type { Transport } from "../src/client";
import { config } from "../src/config";
import type { AgentEvent } from "../src/model";
import { workdir } from "../src/paths";
import { processExec } from "../src/tools/exec";

// The opened Linux app can spawn; keep the test-only module out of its bundle.
const testModule: string = "nsh/test";

/**
 * How long the command the abort interrupts would take. The assertions below
 * compare against this and not against a millisecond budget: starting a shell on
 * Windows was measured at 0.6–1.1 s on a loaded machine, so a tight bound would
 * be a flake rather than a statement about the abort.
 */
const SLEEP_MS = 5000;

/** The abort fires here; anything close to SLEEP_MS means it did not work. */
const ABORT_AFTER_MS = 100;

/** A budget that is clearly "did not wait for the command", with room for a slow shell launch. */
const STOPPED_WITHIN_MS = 3000;

function chunk(payload: unknown): string {
  return "data: " + JSON.stringify(payload) + "\n\n";
}

async function execScenario() {
  const controller = new AbortController();
  const started = Date.now();
  const timer = setTimeout(() => controller.abort(), ABORT_AFTER_MS);
  const result = await processExec("sleep 5", workdir(), 0, controller.signal);
  clearTimeout(timer);
  return { elapsed: Date.now() - started, code: result.code, aborted: result.aborted === true };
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
  const timer = setTimeout(() => agent.abort(), ABORT_AFTER_MS);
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
  await app.waitUntil(() => app.storage().result !== undefined, { timeout: 30000 });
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
      const result = await scenario<{ elapsed: number; code: number | null; aborted: boolean; error?: string }>("exec");
      expect(result.error).toBe(undefined);
      // The fact worth pinning: the command did not run to its own end.
      expect(result.elapsed).toBeLessThan(SLEEP_MS - 1000);
      expect(result.elapsed).toBeLessThan(STOPPED_WITHIN_MS);
      // A child we ended has no exit status of its own. Windows reports the kill
      // as code 1 with no signal, so a "1" here would be the runtime's
      // bookkeeping, not the command's answer.
      expect(result.code).toBe(null);
      expect(result.aborted).toBe(true);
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
      expect(result.elapsed).toBeLessThan(SLEEP_MS - 1000);
      expect(result.elapsed).toBeLessThan(STOPPED_WITHIN_MS);
      expect(result.events.at(-1)).toMatchObject({ type: "done", reason: "aborted" });
      const toolResult = result.messages.find((message) => message.role === "tool");
      // Platform-independent: a stopped command is reported as stopped, never as
      // a command that returned its own status. The wording is bash's, kept so
      // existing readers of this line do not have to change.
      expect(toolResult?.content.startsWith("exit code: signal")).toBe(true);
      expect(toolResult?.content).toContain("interrupted before the command exited");
      expect(result.requests).toBe(1);
    });
  });
}
