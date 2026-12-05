/**
 * The chat-completions client: one request, streamed, turned into a
 * `ChatResult`. History is the loop's business; request-level retries
 * (429 / 5xx / a broken connection) live here.
 */

import { config } from "./config";
import type { ChatResult, Message, StreamEvent, ToolCall, ToolSpec } from "./model";
import { loadProviders, resolveProvider } from "./providers";
import type { ResolvedProvider } from "./providers";
import { SseParser, parseDelta, parseUsage } from "./sse";

export interface Transport {
  /** POSTs `url` and resolves with the body as a stream of decoded text. */
  stream(url: string, headers: Record<string, string>, body: string, signal?: AbortSignal): Promise<AsyncIterable<string>>;
}

/** An `Error` carrying the HTTP status, so a retry can tell 5xx from 401. */
function httpError(status: number, statusText: string, text: string): Error {
  const err = new Error(`${status} ${statusText}: ${text.slice(0, 2000)}`);
  (err as Error & { status?: number }).status = status;
  return err;
}

/** The stream closed without its `[DONE]`: a dropped connection, not a bad request. */
function eofError(): Error {
  const err = new Error("stream ended before [DONE]");
  (err as Error & { code?: string }).code = "EOF";
  return err;
}

/** The real transport: `fetch`, and its body read chunk by chunk. */
export const fetchTransport: Transport = {
  async stream(url, headers, body, signal) {
    const res = await fetch(url, { method: "POST", headers, body, signal });
    if (!res.ok) throw httpError(res.status, res.statusText, await res.text());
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
  let usage: ChatResult["usage"];
  const take = (payloads: string[]): void => {
    for (const payload of payloads) {
      // Usage arrives in its own chunk, whose `choices` is empty.
      const counted = parseUsage(payload);
      if (counted !== null) usage = counted;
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
  if (!parser.done) throw eofError();
  const toolCalls = [...calls.entries()].sort((a, b) => a[0] - b[0]).map(([, call]) => call);
  for (const call of toolCalls) onEvent({ type: "tool", call });
  return { content, toolCalls, usage };
}

/**
 * The request body the endpoint takes. The model comes from the provider
 * resolution, so a `provider.json` that names one is honored; the rest is
 * `config`, which the environment owns.
 *
 * The model is passed in rather than resolved here: the caller has already
 * resolved the provider for this request, and a second, asynchronous
 * resolution would stat the credentials file twice for one call.
 */
export function requestBody(messages: Message[], tools: ToolSpec[], model: string): string {
  return JSON.stringify({
    model,
    messages,
    tools: tools.length > 0 ? tools : undefined,
    tool_choice: tools.length > 0 ? "auto" : undefined,
    stream: true,
    stream_options: { include_usage: true },
    max_tokens: config.maxTokens,
    temperature: config.temperature,
  });
}

/**
 * The url and headers of one request: the resolved provider decides both. The
 * key goes under `authHeader` (bearer by default); the provider's own headers
 * are laid over the defaults, and the key last so a custom header name wins.
 */
function requestTarget(provider: ResolvedProvider): { url: string; headers: Record<string, string> } {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "text/event-stream",
    ...provider.headers,
  };
  headers[provider.authHeader] = `Bearer ${provider.apiKey}`;
  return {
    url: `${provider.baseUrl.replace(/\/+$/, "")}/chat/completions`,
    headers,
  };
}

/** Whether a failed attempt is worth repeating: the endpoint's trouble, not ours. */
export function retryable(err: unknown): boolean {
  const status = typeof err === "object" && err !== null ? (err as { status?: unknown }).status : undefined;
  if (typeof status === "number") return status === 429 || status >= 500;
  const code = typeof err === "object" && err !== null ? (err as { code?: unknown }).code : undefined;
  if (code === "EOF") return true;
  if (err instanceof Error) {
    if (err.name === "AbortError") return false;
    return /fetch failed|network|terminated|socket hang up|ECONNRESET|ETIMEDOUT|ENOTFOUND/i.test(err.message);
  }
  return false;
}

/** Waits `ms`, giving up early when `signal` aborts. */
function sleepMs(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortedError());
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(abortedError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort);
  });
}

function abortedError(): Error {
  const err = new Error("aborted");
  err.name = "AbortError";
  return err;
}

/** Asks the model once, retrying request-level failures up to `config.retryLimit` times. */
export async function chat(
  messages: Message[],
  tools: ToolSpec[],
  onEvent: (event: StreamEvent) => void,
  signal?: AbortSignal,
  transport: Transport = fetchTransport,
): Promise<ChatResult> {
  // The active provider may have changed on disk since the last request: one
  // stat for provider.json, then one for the credentials file if a reference
  // names a key. Both are cheap and both make a rotation take effect here.
  await loadProviders();
  const provider = await resolveProvider();
  if (!provider.apiKey) {
    throw new Error(
      "no API key: put it in the credentials file, or set DEEPSEEK_API_KEY in .env," +
        " or give the provider an apiKeyEnv / apiKey",
    );
  }
  // Once text has reached the screen a retry would repeat it: fail instead.
  let emitted = false;
  const report = (event: StreamEvent): void => {
    if (event.type === "text" && (event.text?.length ?? 0) > 0) emitted = true;
    onEvent(event);
  };
  for (let attempt = 0; ; attempt += 1) {
    try {
      const target = requestTarget(provider);
      const chunks = await transport.stream(target.url, target.headers, requestBody(messages, tools, provider.model), signal);
      return await readStream(chunks, report);
    } catch (err) {
      if (signal?.aborted || emitted || attempt >= config.retryLimit || !retryable(err)) throw err;
      await sleepMs(config.retryDelayMs * 2 ** attempt, signal);
    }
  }
}
