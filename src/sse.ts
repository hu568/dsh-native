/**
 * Server-sent events, as the chat-completions endpoint writes them.
 * Pure: it takes text, it gives back the JSON payloads in it.
 */

/** Splits `data:` lines out of one decoded chunk, keeping what is not complete yet. */
export class SseParser {
  private buffer = "";
  private finished = false;

  /** The stream sent its closing `[DONE]`. */
  get done(): boolean {
    return this.finished;
  }

  /** Feeds a decoded chunk and gives the payloads it completed. */
  push(chunk: string): string[] {
    this.buffer += chunk;
    const payloads: string[] = [];
    for (;;) {
      const index = this.buffer.indexOf("\n");
      if (index < 0) break;
      const line = this.buffer.slice(0, index).replace(/\r$/, "");
      this.buffer = this.buffer.slice(index + 1);
      const payload = this.take(line);
      if (payload !== null) payloads.push(payload);
    }
    return payloads;
  }

  /** Drops the stream's end and gives the last payload, if any. */
  flush(): string[] {
    const rest = this.buffer;
    this.buffer = "";
    const payload = rest.length > 0 ? this.take(rest) : null;
    return payload === null ? [] : [payload];
  }

  private take(line: string): string | null {
    if (!line.startsWith("data:")) return null;
    const data = line.slice(5).trim();
    if (data === "[DONE]") {
      this.finished = true;
      return null;
    }
    if (data.length === 0) return null;
    return data;
  }
}

/** One streamed delta, read into the assistant message it belongs to. */
export interface Delta {
  content: string;
  toolCalls: { index: number; id: string; name: string; arguments: string }[];
}

/** Reads one `choices[0].delta` of a chunk; `null` when the chunk carries none. */
export function parseDelta(payload: string): Delta | null {
  let chunk: unknown;
  try {
    chunk = JSON.parse(payload);
  } catch {
    return null;
  }
  const delta = readDelta(chunk);
  if (delta === null) return null;
  const content = typeof delta.content === "string" ? delta.content : "";
  const calls: Delta["toolCalls"] = [];
  if (Array.isArray(delta.tool_calls)) {
    for (const piece of delta.tool_calls) {
      if (typeof piece !== "object" || piece === null) continue;
      const call = piece as Record<string, unknown>;
      const fn = (call.function ?? {}) as Record<string, unknown>;
      calls.push({
        index: typeof call.index === "number" ? call.index : 0,
        id: typeof call.id === "string" ? call.id : "",
        name: typeof fn.name === "string" ? fn.name : "",
        arguments: typeof fn.arguments === "string" ? fn.arguments : "",
      });
    }
  }
  if (content.length === 0 && calls.length === 0) return null;
  return { content, toolCalls: calls };
}

/** Reads a chunk's top-level `usage`; `null` when the chunk carries none. */
export function parseUsage(payload: string): { promptTokens: number; completionTokens: number } | null {
  let chunk: unknown;
  try {
    chunk = JSON.parse(payload);
  } catch {
    return null;
  }
  if (typeof chunk !== "object" || chunk === null) return null;
  const usage = (chunk as Record<string, unknown>).usage;
  if (typeof usage !== "object" || usage === null) return null;
  const raw = usage as Record<string, unknown>;
  const prompt = typeof raw.prompt_tokens === "number" ? raw.prompt_tokens : 0;
  const completion = typeof raw.completion_tokens === "number" ? raw.completion_tokens : 0;
  if (prompt === 0 && completion === 0) return null;
  return { promptTokens: prompt, completionTokens: completion };
}

function readDelta(chunk: unknown): Record<string, unknown> | null {
  if (typeof chunk !== "object" || chunk === null) return null;
  const choices = (chunk as Record<string, unknown>).choices;
  if (!Array.isArray(choices) || choices.length === 0) return null;
  const first = choices[0];
  if (typeof first !== "object" || first === null) return null;
  const delta = (first as Record<string, unknown>).delta;
  return typeof delta === "object" && delta !== null ? (delta as Record<string, unknown>) : null;
}
