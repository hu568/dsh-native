/**
 * The loop: ask the model, run the calls it makes, answer with their results,
 * until it stops calling tools. Nothing here throws out of a tool call.
 */

import { chat } from "./client";
import type { Transport } from "./client";
import { config } from "./config";
import type { AgentEvent, ChatResult, Message, StreamEvent, ToolSpec, Usage } from "./model";
import { runTool as executeTool, specs } from "./tools";

/** Why a turn ended, and the messages it left behind. */
export interface LoopResult {
  reason: "stop" | "max_steps" | "aborted";
  messages: Message[];
}

export interface RunLoopOptions {
  messages: Message[];
  specs: ToolSpec[];
  runTool: (name: string, args: Record<string, unknown>) => Promise<string>;
  chat: (messages: Message[], tools: ToolSpec[], onEvent: (event: StreamEvent) => void) => Promise<ChatResult>;
  maxSteps: number;
  onEvent: (event: AgentEvent) => void;
  signal?: AbortSignal;
}

/** A thrown value as one line of text. */
function message(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  return String(err);
}

/** The call's arguments as an object; anything else is an error for the model. */
function parseArgs(raw: string): Record<string, unknown> {
  const text = raw.trim();
  if (text.length === 0) return {};
  const parsed: unknown = JSON.parse(text);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("arguments must be a JSON object");
  }
  return parsed as Record<string, unknown>;
}

/**
 * Keeps the system message and the newest messages, never leaving a tool
 * result without the assistant call that asked for it.
 */
export function trimHistory(messages: Message[], limit: number): void {
  if (limit <= 0 || messages.length <= limit) return;
  const head = messages.length > 0 && messages[0].role === "system" ? 1 : 0;
  let cut = messages.length - Math.max(1, limit - head);
  if (cut <= head) return;
  // A window never starts on a tool result: drop it rather than orphan it.
  while (cut < messages.length && messages[cut].role === "tool") cut += 1;
  if (cut >= messages.length) return;
  messages.splice(head, cut - head);
}

/** Runs one turn: request, tool calls, request again, until it stops. */
export async function runLoop(opts: RunLoopOptions): Promise<LoopResult> {
  const { messages, specs: toolSpecs, onEvent, signal } = opts;
  const stream = (event: StreamEvent): void => {
    if (event.type === "text" && typeof event.text === "string") {
      onEvent({ type: "text", text: event.text });
    }
  };
  for (let step = 0; step < opts.maxSteps; step += 1) {
    if (signal?.aborted) return { reason: "aborted", messages };
    onEvent({ type: "step", index: step });
    const result = await opts.chat(messages, toolSpecs, stream);
    const assistant: Message = { role: "assistant", content: result.content };
    if (result.toolCalls.length > 0) assistant.tool_calls = result.toolCalls;
    messages.push(assistant);
    if (result.toolCalls.length === 0) return { reason: "stop", messages };
    if (signal?.aborted) return { reason: "aborted", messages };
    // Calls of one turn are independent: run them together, report in call order.
    for (const call of result.toolCalls) {
      onEvent({ type: "tool_start", id: call.id, name: call.function.name, args: call.function.arguments });
    }
    const outcomes = await Promise.all(
      result.toolCalls.map(async (call) => {
        const name = call.function.name;
        try {
          const args = parseArgs(call.function.arguments);
          if (signal?.aborted) return { call, name, text: "Error: aborted", isError: true };
          return { call, name, text: await opts.runTool(name, args), isError: false };
        } catch (err) {
          // One failed call is its own error result; the others still answer.
          return { call, name, text: "Error: " + message(err), isError: true };
        }
      }),
    );
    for (const outcome of outcomes) {
      messages.push({ role: "tool", content: outcome.text, tool_call_id: outcome.call.id });
      onEvent({ type: "tool_end", id: outcome.call.id, name: outcome.name, text: outcome.text, isError: outcome.isError });
    }
    if (signal?.aborted) return { reason: "aborted", messages };
  }
  return { reason: "max_steps", messages };
}

export interface AgentOptions {
  /** Injected for tests; the default one uses `fetch`. */
  transport?: Transport;
  /** Overrides the working directory given as the second argument. */
  cwd?: string;
}

/** One conversation: the system message, the history, and the loop over it. */
export class Agent {
  readonly messages: Message[] = [];
  private readonly system: string;
  private readonly cwd: string;
  private readonly transport?: Transport;
  private controller = new AbortController();
  private promptTokens = 0;
  private completionTokens = 0;

  constructor(system: string, cwd: string, options: AgentOptions = {}) {
    this.system = system;
    this.cwd = options.cwd ?? cwd;
    this.transport = options.transport;
    this.messages.push({ role: "system", content: system });
  }

  /** Aborts the request in flight and stops any further tool call. */
  abort(): void {
    this.controller.abort();
  }

  /** Tokens the endpoint counted for this conversation so far. */
  get usage(): { promptTokens: number; completionTokens: number } {
    return { promptTokens: this.promptTokens, completionTokens: this.completionTokens };
  }

  /** Prompt and completion tokens together. */
  get totalTokens(): number {
    return this.promptTokens + this.completionTokens;
  }

  /** Forgets the conversation, keeping the system message. */
  reset(): void {
    this.controller = new AbortController();
    this.promptTokens = 0;
    this.completionTokens = 0;
    this.messages.length = 0;
    this.messages.push({ role: "system", content: this.system });
  }

  /** Runs one user turn, reporting every step through `onEvent`. */
  async run(userText: string, onEvent: (event: AgentEvent) => void, signal?: AbortSignal): Promise<void> {
    this.messages.push({ role: "user", content: userText });
    // An aborted agent starts its next turn with a fresh signal.
    if (this.controller.signal.aborted) this.controller = new AbortController();
    const inner = this.controller.signal;
    const combined = signal === undefined ? inner : AbortSignal.any([signal, inner]);
    try {
      const result = await runLoop({
        messages: this.messages,
        specs: specs(),
        runTool: (name, args) => executeTool(name, args, { cwd: this.cwd, signal: combined }),
        chat: async (messages, tools, stream) => {
          trimHistory(messages, config.historyLimit);
          const result = await chat(messages, tools, stream, combined, this.transport);
          this.addUsage(result.usage);
          return result;
        },
        maxSteps: config.maxSteps,
        onEvent,
        signal: combined,
      });
      onEvent({ type: "done", reason: result.reason });
    } catch (err) {
      onEvent({ type: "done", reason: "error", message: message(err) });
    }
  }

  private addUsage(usage?: Usage): void {
    if (usage === undefined) return;
    this.promptTokens += usage.promptTokens;
    this.completionTokens += usage.completionTokens;
  }
}