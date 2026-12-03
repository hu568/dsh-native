/**
 * The chat-completions client: one request, streamed, turned into a
 * `ChatResult`. Retries and history are the loop's business, not its own.
 */

import { config } from "./config";
import type { ChatResult, Message, StreamEvent, ToolCall, ToolSpec } from "./model";
import { SseParser, parseDelta } from "./sse";

export interface Transport {
  /** POSTs `url` and resolves with the body as a stream of decoded text. */
  stream(url: string, headers: Record<string, string>, body: string, signal?: AbortSignal): Promise<AsyncIterable<string>>;
}

/** The real transport: `fetch`, and its body read chunk by chunk. */
export const fetchTransport: Transport = {
  async stream(url, headers, body, signal) {
    const res = await fetch(url, { method: "POST", headers, body, signal });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`${res.status} ${res.statusText}: ${text.slice(0, 2000)}`);
    }
    const reader = res.body?.getReader();
    return {
      async *[Symbol.asyncIterator]() {
        if (!reader) return;
        const decoder = new TextDecoder();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          yield decoder.decode(value, { stream: true });
        }
        yield decoder.decode();
      },
    };
  },
};

/** Reads one streamed response into the assistant message it makes. */
export async function readStream(
  chunks: AsyncIterable<string>,
  onEvent: (event: StreamEvent) => void,
): Promise<ChatResult> {
  const parser = new SseParser();
  const calls = new Map<number, ToolCall>();
  let content = "";
  const take = (payloads: string[]): void => {
    for (const payload of payloads) {
      const delta = parseDelta(payload);
      if (delta === null) continue;
      if (delta.content.length > 0) {
        content += delta.content;
        onEvent({ type: "text", text: delta.content });
      }
      for (const piece of delta.toolCalls) {
        let call = calls.get(piece.index);
        if (call === undefined) {
          call = { id: piece.id || `call_${piece.index}`, type: "function", function: { name: "", arguments: "" } };
          calls.set(piece.index, call);
        }
        if (piece.id.length > 0) call.id = piece.id;
        call.function.name += piece.name;
        call.function.arguments += piece.arguments;
      }
    }
  };
  for await (const chunk of chunks) take(parser.push(chunk));
  take(parser.flush());
  const toolCalls = [...calls.entries()].sort((a, b) => a[0] - b[0]).map(([, call]) => call);
  for (const call of toolCalls) onEvent({ type: "tool", call });
  return { content, toolCalls };
}

/** The request body the endpoint takes. */
export function requestBody(messages: Message[], tools: ToolSpec[]): string {
  return JSON.stringify({
    model: config.model,
    messages,
    tools: tools.length > 0 ? tools : undefined,
    tool_choice: tools.length > 0 ? "auto" : undefined,
    stream: true,
    max_tokens: config.maxTokens,
    temperature: config.temperature,
  });
}

/** Asks the model once about `messages`, reporting text and calls as they arrive. */
export async function chat(
  messages: Message[],
  tools: ToolSpec[],
  onEvent: (event: StreamEvent) => void,
  signal?: AbortSignal,
  transport: Transport = fetchTransport,
): Promise<ChatResult> {
  if (!config.apiKey) throw new Error("no API key: set DEEPSEEK_API_KEY in .env");
  const chunks = await transport.stream(
    `${config.baseUrl}/chat/completions`,
    {
      "content-type": "application/json",
      authorization: `Bearer ${config.apiKey}`,
      accept: "text/event-stream",
    },
    requestBody(messages, tools),
    signal,
  );
  return readStream(chunks, onEvent);
}
