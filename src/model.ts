/** The wire types of the OpenAI-shaped chat-completions API, and the events the loop reports. */

export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export interface Message {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  /** The assistant's calls, which the following `tool` messages answer. */
  tool_calls?: ToolCall[];
  /** A `tool` message's call. */
  tool_call_id?: string;
}

/** A tool the model may call: a name, a description and a JSON Schema. */
export interface ToolSpec {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: {
      type: "object";
      properties: Record<string, unknown>;
      required?: string[];
      additionalProperties?: boolean;
    };
  };
}

/** What `chat` reports while it streams. */
export interface StreamEvent {
  type: "text" | "tool";
  text?: string;
  call?: ToolCall;
}

/** Tokens the endpoint counted for one request. */
export interface Usage {
  promptTokens: number;
  completionTokens: number;
}

export interface ChatResult {
  content: string;
  toolCalls: ToolCall[];
  /** Absent when the endpoint reported none. */
  usage?: Usage;
}

/** What the agent reports to the UI while a turn runs. */
export type AgentEvent =
  | { type: "text"; text: string }
  | { type: "tool_start"; id: string; name: string; args: string }
  | { type: "tool_end"; id: string; name: string; text: string; isError: boolean }
  | { type: "step"; index: number }
  | { type: "done"; reason: "stop" | "max_steps" | "aborted" | "error"; message?: string };
