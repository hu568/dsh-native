/**
 * A feasibility probe for pi's `tool_search` on this repository's tool layer.
 *
 * What it pins, with code that runs:
 *  1. a search tool over the static registry can be written with the existing
 *     `Tool` interface (keyword scoring, no dependency), and its `run`
 *     answers **text** — the model cannot call what the text names;
 *  2. `run()` has no channel back into the declarations: the loop hands the
 *     first request one `ToolSpec[]` snapshot and reuses that same array for
 *     every later request of the turn, so nothing a tool returns can add a
 *     declaration before the next request;
 *  3. `specs()` already declares every registry tool, so a full declaration
 *     makes the search itself useless here: it can only find tools the model
 *     was already offered.
 *
 * It changes no behaviour: nothing is pushed into the registry outside a
 * try/finally that restores it, and only the registry's own array is read.
 */

import { describe, expect, test } from "nsh/test";
import { runTool, specs, tools } from "../src/tools";
import type { Tool, ToolContext } from "../src/tools/types";
import type { ChatResult, Message, ToolCall, ToolSpec } from "../src/model";

/** The words of a query, lower case. */
function terms(query: string): string[] {
  return query
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .filter((term) => term.length > 1);
}

/**
 * A keyword score, not BM25: a term in the name counts most, one in the
 * description next, one in the parameter names last. Enough for a registry of
 * a few tools, and no dependency.
 */
export function scoreTool(query: string, tool: Tool): number {
  const name = tool.name.toLowerCase();
  const description = tool.description.toLowerCase();
  const parameters = Object.keys(tool.parameters.properties).join(" ").toLowerCase();
  let score = 0;
  for (const term of terms(query)) {
    if (name.includes(term)) score += 5;
    if (description.includes(term)) score += 2;
    if (parameters.includes(term)) score += 1;
  }
  return score;
}

/** The tools matching `query`, best first: names, descriptions, parameters. */
export function searchTools(query: string, limit = 3): Tool[] {
  return tools
    .map((tool) => ({ tool, score: scoreTool(query, tool) }))
    .filter((match) => match.score > 0)
    .sort((a, b) => b.score - a.score || a.tool.name.localeCompare(b.tool.name))
    .slice(0, limit)
    .map((match) => match.tool);
}

/** What the model reads for a match: enough to decide, nothing callable. */
function summarize(tool: Tool): string {
  const parameters = Object.keys(tool.parameters.properties)
    .map((name) => (tool.parameters.required?.includes(name) ? name + "*" : name))
    .join(", ");
  return "- " + tool.name + ": " + tool.description + " | parameters: " + (parameters.length > 0 ? parameters : "(none)");
}

/** pi's loader, as far as the string-returning `Tool` interface permits. */
export const toolSearch: Tool = {
  name: "tool_search",
  description: "Searches the tool registry for tools the task may need and reports their names, descriptions and parameters.",
  parameters: {
    type: "object",
    properties: {
      query: { type: "string", description: "The capability or task to search for." },
      limit: { type: "number", description: "How many tools to report at most; defaults to 3." },
    },
    required: ["query"],
    additionalProperties: false,
  },
  async run(args: Record<string, unknown>, _ctx: ToolContext): Promise<string> {
    const query = typeof args.query === "string" ? args.query : "";
    const limit = typeof args.limit === "number" && args.limit > 0 ? Math.floor(args.limit) : 3;
    const matches = searchTools(query, limit);
    if (matches.length === 0) return "No tools match: " + query;
    // Text only: the loader cannot declare anything, so it says what it found.
    return matches.map(summarize).join("\n");
  },
};

function call(id: string, name: string, args: string): ToolCall {
  return { id, type: "function", function: { name, arguments: args } };
}

/** A scripted model that records the declarations each request carries. */
function scripted(responses: ChatResult[]): { chat: (messages: Message[], specs: ToolSpec[]) => Promise<ChatResult>; seen: ToolSpec[][] } {
  const seen: ToolSpec[][] = [];
  let index = 0;
  const chat = async (messages: Message[], declaration: ToolSpec[]): Promise<ChatResult> => {
    seen.push(declaration);
    const next = responses[index];
    index += 1;
    if (next === undefined) throw new Error("the loop asked more often than scripted");
    return next;
  };
  return { chat, seen };
}

const declarations = specs();
const declaredNames = declarations.map((spec) => spec.function.name);

describe("tool_search over the static registry", () => {
  test("finds a tool by a word from its name or description", async () => {
    const target = tools.find((tool) => tool.name === "grep") ?? tools[0];
    const text = await toolSearch.run({ query: target.name }, { cwd: "." });
    expect(typeof text).toBe("string");
    expect(text).toContain("- " + target.name + ": ");
    // The summary carries what the model would need to recognise the tool:
    // its description and its parameter names, not a callable declaration.
    expect(text).toContain(" | parameters: ");
  });

  test("reports no match rather than throwing", async () => {
    const text = await toolSearch.run({ query: "qqzzxx" }, { cwd: "." });
    expect(text.startsWith("No tools match: ")).toBe(true);
  });

  test("run() returns a string: there is no channel for declarations", async () => {
    const text = await toolSearch.run({ query: "read file" }, { cwd: "." });
    expect(typeof text).toBe("string");
    // A structured payload is still just the string of a tool result.
    const smuggled = JSON.stringify({ text: "done", declareTools: ["__probe_extra__"] });
    expect(typeof smuggled).toBe("string");
    // ... and the registry it names never gains that tool: unknown names throw.
    await expect(runTool("__probe_extra__", {}, { cwd: "." })).rejects.toThrow("unknown tool: __probe_extra__");
  });
});

describe("declarations are read again before every request", () => {
  test("a fixed specs array is reused for every request of the turn", async () => {
    const { chat, seen } = scripted([
      { content: "", toolCalls: [call("c1", "tool_search", '{"query":"read file"}')] },
      { content: "", toolCalls: [call("c2", "tool_search", '{"query":"run command"}')] },
      { content: "done", toolCalls: [] },
    ]);
    const messages: Message[] = [{ role: "system", content: "s" }, { role: "user", content: "u" }];
    const { runLoop } = await import("../src/agent");
    const result = await runLoop({
      messages,
      specs: declarations,
      // The probe tool would be in the registry in a real build; here it is
      // added by hand so the loop has something to call.
      runTool: async (name, args) => (name === "tool_search" ? toolSearch.run(args, { cwd: "." }) : ""),
      chat: (messages2, specs2) => chat(messages2, specs2),
      maxSteps: 5,
      onEvent: () => {},
    });
    expect(result.reason).toBe("stop");
    expect(seen).toHaveLength(3);
    // The caller passed one array: the loop hands it back as it is.
    expect(seen[0]).toBe(seen[1]);
    expect(seen[1]).toBe(seen[2]);
    expect(seen.every((declared) => declared.length === declarations.length)).toBe(true);
    // The search result is a tool message, verbatim, and declares nothing.
    expect(messages.filter((m) => m.role === "tool").map((m) => m.tool_call_id)).toEqual(["c1", "c2"]);
    expect(String(messages.filter((m) => m.role === "tool")[0].content)).toContain("grep");
  });

  test("specsFor is read again per request, so a change reaches the next one", async () => {
    const { chat, seen } = scripted([
      { content: "", toolCalls: [call("c1", "tool_search", '{"query":"read file"}')] },
      { content: "done", toolCalls: [] },
    ]);
    // A registry that grows after the first request: the second request of the
    // same turn sees the new tool, which the fixed-specs form cannot do.
    let offered: Tool[] = [...tools];
    const messages: Message[] = [{ role: "system", content: "s" }, { role: "user", content: "u" }];
    const { runLoop } = await import("../src/agent");
    await runLoop({
      messages,
      specs: specs(offered),
      specsFor: () => specs(offered),
      runTool: async (name, args) => (name === "tool_search" ? toolSearch.run(args, { cwd: "." }) : ""),
      chat: async (messages2, declared) => {
        offered = [...offered, toolSearch];
        return chat(messages2, declared);
      },
      maxSteps: 5,
      onEvent: () => {},
    });
    expect(seen).toHaveLength(2);
    expect(seen[0]).not.toBe(seen[1]);
    expect(seen[0].map((spec) => spec.function.name)).not.toContain("tool_search");
    expect(seen[1].map((spec) => spec.function.name)).toContain("tool_search");
  });

  test("a registry push is visible to specs() only, never to the turn's snapshot", async () => {
    const extra: Tool = {
      name: "__probe_pushed__",
      description: "A tool registered after the turn started.",
      parameters: { type: "object", properties: {} },
      async run(): Promise<string> {
        return "pushed";
      },
    };
    const before = tools.length;
    tools.push(extra);
    try {
      // The registry is a module-level, unfrozen array: specs() follows it.
      expect(tools.length).toBe(before + 1);
      expect(specs().map((spec) => spec.function.name)).toContain("__probe_pushed__");
      // But the array the loop was given is its own snapshot: it does not grow.
      expect(declarations.length).toBe(before);
      expect(declaredNames).not.toContain("__probe_pushed__");
    } finally {
      tools.length = before;
    }
  });
});

describe("full declaration leaves nothing to discover", () => {
  test("every registry tool is already declared", () => {
    expect(declarations).toHaveLength(tools.length);
    for (const tool of tools) {
      expect(declaredNames).toContain(tool.name);
    }
    // Therefore every name a search can report was offered already: the
    // result adds text, not a callable declaration.
    for (const tool of tools) {
      const text = summarize(tool);
      expect(text.startsWith("- " + tool.name + ": ")).toBe(true);
      expect(declaredNames).toContain(tool.name);
    }
  });

  test("specs() is the only source of declarations", () => {
    const names = specs().map((spec) => spec.function.name);
    expect(names).toEqual(tools.map((tool) => tool.name));
    // A host's own set is declared the same way, and only that set.
    const injected = specs([tools[0]]);
    expect(injected.map((spec) => spec.function.name)).toEqual([tools[0].name]);
  });
});