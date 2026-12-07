/**
 * Session resilience: adversarial cases derived from the frozen contract
 * (PLAN/08 §6/§7/§8/§11/§13), not from the implementation's own tests.
 *
 * The point is to distrust the writer: v0 records and JSONL segments are
 * hand-written here, so a bug in save/append cannot hide a bug in load/list.
 * Every case runs in TMP/session-resilience/<fresh id>, removed in a finally.
 */

import { describe, expect, test } from "nsh/test";
import fs from "fs/promises";
import { join } from "path";
import { Agent } from "../src/agent";
import type { Transport } from "../src/client";
import { config } from "../src/config";
import { appRoot } from "../src/paths";
import { createFileStore, newSessionId } from "../src/session";
import { SESSION_FORMAT_VERSION, titleSet, usageEvent, userMessage } from "../src/session-log";
import type { SessionRecord } from "../src/session";
import type { Message, ToolCall } from "../src/model";

const BASE = join(appRoot(), "TMP/session-resilience");

/** nsh's fs/promises has no recursive remove: walk, unlink, rmdir. */
async function remove(path: string): Promise<void> {
  let info;
  try {
    info = await fs.lstat(path);
  } catch {
    return;
  }
  if (!info.isDirectory()) {
    await fs.unlink(path);
    return;
  }
  for (const name of await fs.readdir(path)) await remove(join(path, name));
  await fs.rmdir(path);
}

/** Run one case in a directory of its own and always clean it up. */
async function withDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = join(BASE, newSessionId());
  await fs.mkdir(dir, { recursive: true });
  try {
    await run(dir);
  } finally {
    await remove(dir);
  }
}

function record(id: string, title: string, at: number, messages: Message[]): SessionRecord {
  return { id, title, createdAt: at, updatedAt: at, messages };
}

/** role:text per message, for terse order assertions. */
function contents(messages: readonly Message[]): string[] {
  return messages.map((message) => message.role + ":" + message.content);
}

function call(id: string, name: string): ToolCall {
  return { id, type: "function", function: { name, arguments: "{}" } };
}

/** The committed segment files of one session, sorted by first seq. */
async function segmentNames(dir: string, id: string): Promise<string[]> {
  const names = await fs.readdir(join(dir, id, "log"));
  return names.filter((name) => name.endsWith(".jsonl")).sort();
}

interface SegmentOnDisk {
  name: string;
  seqs: number[];
  types: string[];
}

/** Parse the committed segments from disk so name/seq continuity is checked on bytes. */
async function segmentsOnDisk(dir: string, id: string): Promise<SegmentOnDisk[]> {
  const out: SegmentOnDisk[] = [];
  for (const name of await segmentNames(dir, id)) {
    const text = await fs.readFile(join(dir, id, "log", name), "utf8");
    const lines = text.split("\n").filter((line) => line.length > 0);
    const events = lines.map((line) => JSON.parse(line) as { seq: number; type: string });
    out.push({
      name,
      seqs: events.map((event) => event.seq),
      types: events.map((event) => event.type),
    });
  }
  return out;
}

/**
 * Run a call that must fail and return whatever it threw. The thunk matters:
 * `open`/`append` validate the id synchronously and throw before returning a
 * promise, while `save`/`load` reject — both must be caught the same way.
 */
async function rejection(work: () => Promise<unknown>): Promise<unknown> {
  try {
    await work();
  } catch (error) {
    return error;
  }
  throw new Error("expected the call to fail, but it resolved");
}

describe("v0 → v1 migration", () => {
  test("migrates a hand-written v0 record without changing its history and lists it once", async () => {
    await withDir(async (dir) => {
      const id = "legacy-one";
      // A record as the pre-refactor store wrote it: whole JSON, no usage.
      const messages: Message[] = [
        { role: "user", content: "旧问题\n请修一下" },
        { role: "assistant", content: "", tool_calls: [call("call-legacy", "bash")] },
        { role: "tool", content: "Error: no such file", tool_call_id: "call-legacy" },
        { role: "assistant", content: "done" },
      ];
      const legacy: SessionRecord = { id, title: "旧版本的自定义标题", createdAt: 7, updatedAt: 9, messages };
      await fs.writeFile(join(dir, id + ".json"), JSON.stringify(legacy, null, 2));
      const store = createFileStore(dir);

      // list() reads v0 but must not migrate it.
      const before = await store.list();
      expect(before.map((summary) => summary.id)).toEqual([id]);
      expect(before[0].title).toBe("旧版本的自定义标题");
      expect(await fs.exists(join(dir, id + ".json"))).toBe(true);

      const loaded = await store.load(id);
      expect(loaded?.messages).toEqual(messages);
      expect(loaded?.title).toBe("旧版本的自定义标题");
      expect(loaded?.createdAt).toBe(7);
      expect(loaded?.updatedAt).toBe(9);

      expect(await fs.exists(join(dir, id, "header.json"))).toBe(true);
      expect(await fs.exists(join(dir, id + ".json"))).toBe(false);
      const header = JSON.parse(await fs.readFile(join(dir, id, "header.json"), "utf8")) as {
        version: number;
        id: string;
        title: string;
      };
      expect(header.version).toBe(SESSION_FORMAT_VERSION);
      expect(header.id).toBe(id);
      expect(header.title).toBe("旧版本的自定义标题");

      // Exactly one row: the v1 header wins and the deleted v0 file adds nothing.
      const after = await store.list();
      expect(after.map((summary) => summary.id)).toEqual([id]);
      expect(after[0].title).toBe("旧版本的自定义标题");
    });
  });
});

describe("list() reads only the header", () => {
  test("lists a session whose committed segment is damaged, and only load() fails", async () => {
    await withDir(async (dir) => {
      const id = "list-a";
      const store = createFileStore(dir);
      const base = record(id, "标题来自 header", 1, [{ role: "user", content: "one" }]);
      await store.save(base);
      await store.save({ ...base, updatedAt: 2, messages: [...base.messages, { role: "assistant", content: "two" }] });
      expect(await segmentNames(dir, id)).toHaveLength(2);
      // Damaging segment 0 makes it a middle segment (segment 1 still follows).
      await fs.writeFile(join(dir, id, "log", "00000000.jsonl"), "{ this is not an event\n");

      const summaries = await store.list();
      expect(summaries.map((summary) => summary.id)).toEqual([id]);
      expect(summaries[0].title).toBe("标题来自 header");
      await expect(store.load(id)).rejects.toThrow(TypeError);
    });
  });

  test("hides a session with a broken header from the list and fails its load", async () => {
    await withDir(async (dir) => {
      const store = createFileStore(dir);
      await store.save(record("good", "列出来的", 1, [{ role: "user", content: "good" }]));
      await store.save(record("bad-header", "看不见的", 2, [{ role: "user", content: "bad" }]));
      await fs.writeFile(join(dir, "bad-header", "header.json"), "{ not json");

      expect((await store.list()).map((summary) => summary.id)).toEqual(["good"]);
      await expect(store.load("bad-header")).rejects.toThrow(TypeError);
    });
  });
});

describe("a crash tail", () => {
  test("keeps the complete prefix, renames the torn segment and appends after it", async () => {
    await withDir(async (dir) => {
      const id = "torn-1";
      const store = createFileStore(dir);
      const base = record(id, "one", 1, [{ role: "user", content: "one" }]);
      await store.save(base);
      await store.save({ ...base, updatedAt: 2, messages: [...base.messages, { role: "assistant", content: "two" }] });
      expect(await segmentNames(dir, id)).toEqual(["00000000.jsonl", "00000001.jsonl"]);

      const path = join(dir, id, "log", "00000001.jsonl");
      const text = await fs.readFile(path, "utf8");
      // Half of the first JSON line: what a crash between writes leaves behind.
      const lineEnd = text.indexOf("\n");
      await fs.writeFile(path, text.slice(0, Math.max(1, Math.floor(lineEnd / 2))));

      const loaded = await store.load(id);
      expect(contents(loaded!.messages)).toEqual(["user:one"]);
      expect(await fs.exists(path)).toBe(false);
      expect(await fs.exists(path + ".torn")).toBe(true);

      // The next save continues at the seq the complete prefix ended on.
      await store.save({ ...base, updatedAt: 3, messages: [...base.messages, { role: "assistant", content: "two" }] });
      const reopened = await store.open(id);
      expect(reopened!.events.map((event) => event.seq)).toEqual([0, 1]);
      expect(reopened!.events.map((event) => event.type)).toEqual(["user/message", "assistant/message"]);
      expect(contents((await store.load(id))!.messages)).toEqual(["user:one", "assistant:two"]);
      expect(await segmentNames(dir, id)).toEqual(["00000000.jsonl", "00000001.jsonl"]);
    });
  });

  test("refuses a session whose middle segment is damaged without renaming it", async () => {
    await withDir(async (dir) => {
      const id = "middle-1";
      const store = createFileStore(dir);
      const base = record(id, "one", 1, [{ role: "user", content: "one" }]);
      await store.save(base);
      await store.save({ ...base, updatedAt: 2, messages: [...base.messages, { role: "assistant", content: "two" }] });
      await fs.writeFile(join(dir, id, "log", "00000000.jsonl"), "{not an event\n");

      await expect(store.load(id)).rejects.toThrow(TypeError);
      expect((await store.list()).map((summary) => summary.id)).toEqual([id]);
      // Only a tail may be torn; a middle segment is left in place for inspection.
      expect(await fs.exists(join(dir, id, "log", "00000000.jsonl"))).toBe(true);
    });
  });
});

describe("crash repair", () => {
  /** Write a v1 session whose log ends with an unanswered tool call, by hand. */
  async function writeCrashedSession(dir: string, id: string): Promise<void> {
    await fs.mkdir(join(dir, id, "log"), { recursive: true });
    await fs.writeFile(
      join(dir, id, "header.json"),
      JSON.stringify({ version: SESSION_FORMAT_VERSION, id, createdAt: 100, updatedAt: 200, title: "run the tool" }) + "\n",
    );
    const events = [
      { seq: 0, at: 100, type: "user/message", data: { content: "run the tool" } },
      { seq: 1, at: 101, type: "assistant/message", data: { content: "", toolCalls: [call("call-open", "bash")] } },
    ];
    await fs.writeFile(
      join(dir, id, "log", "00000000.jsonl"),
      events.map((event) => JSON.stringify(event)).join("\n") + "\n",
    );
  }

  test("closes a hand-written open tool call exactly once, on disk", async () => {
    await withDir(async (dir) => {
      const id = "repair-1";
      await writeCrashedSession(dir, id);
      const first = createFileStore(dir);

      const loaded = await first.load(id);
      const tool = loaded!.messages.at(-1);
      expect(tool?.role).toBe("tool");
      expect(tool?.tool_call_id).toBe("call-open");
      const text = tool?.content ?? "";
      expect(text).toContain("TOOL_OUTCOME_UNKNOWN");
      expect(text).toContain("bash");

      const opened = await first.open(id);
      expect(opened!.events.map((event) => event.seq)).toEqual([0, 1, 2, 3]);
      expect(opened!.events.map((event) => event.type)).toEqual([
        "user/message",
        "assistant/message",
        "tool/result",
        "session/recovered",
      ]);
      const resultEvent = opened!.events[2];
      if (resultEvent.type !== "tool/result") throw new Error("expected a tool/result event");
      expect(resultEvent.data.isError).toBe(true);
      const recoveredEvent = opened!.events[3];
      if (recoveredEvent.type !== "session/recovered") throw new Error("expected a session/recovered event");
      expect(recoveredEvent.data.reason).toBe("open-tool-call");
      expect(recoveredEvent.data.addedToolResults).toBe(1);
      const onDisk = await segmentNames(dir, id);
      expect(onDisk).toEqual(["00000000.jsonl", "00000002.jsonl"]);

      // A second store instance is a second process: the repair must come from disk.
      const second = createFileStore(dir);
      const again = await second.load(id);
      expect(again!.messages).toEqual(loaded!.messages);
      const reopened = await second.open(id);
      expect(reopened!.events).toHaveLength(4);
      expect(reopened!.events.filter((event) => event.type === "session/recovered")).toHaveLength(1);
      expect(await segmentNames(dir, id)).toEqual(onDisk);
    });
  });
});

describe("concurrent writers", () => {
  test("serializes many appends to one id: contiguous seqs, one segment each, no duplicates", async () => {
    await withDir(async (dir) => {
      const id = "race-append";
      const store = createFileStore(dir);
      const texts = ["m0", "m1", "m2", "m3", "m4"];
      await Promise.all(texts.map((text) => store.append(id, [userMessage(text)])));

      const opened = await store.open(id);
      expect(opened!.events.map((event) => event.seq)).toEqual([0, 1, 2, 3, 4]);
      expect(opened!.events.every((event) => event.type === "user/message")).toBe(true);
      const loaded = await store.load(id);
      expect(contents(loaded!.messages)).toEqual(texts.map((text) => "user:" + text));
      expect(new Set(contents(loaded!.messages)).size).toBe(texts.length);

      const segments = await segmentsOnDisk(dir, id);
      expect(segments).toHaveLength(5);
      const seqs: number[] = [];
      for (const segment of segments) {
        // The file name is the first seq the segment holds, written exactly once.
        expect(segment.name).toBe(String(segment.seqs[0]).padStart(8, "0") + ".jsonl");
        expect(segment.seqs).toEqual(segment.seqs.map((_, index) => segment.seqs[0] + index));
        for (const seq of segment.seqs) seqs.push(seq);
      }
      expect(seqs).toEqual([0, 1, 2, 3, 4]);
    });
  });

  test("serializes repeated saves of the same record without duplicating events", async () => {
    await withDir(async (dir) => {
      const id = "race-save";
      const store = createFileStore(dir);
      const base = record(id, "one", 1, [{ role: "user", content: "one" }]);
      await store.save(base);
      const next: SessionRecord = {
        ...base,
        updatedAt: 2,
        messages: [...base.messages, { role: "assistant", content: "two" }],
      };
      await Promise.all([store.save(next), store.save(next), store.save(next)]);

      const opened = await store.open(id);
      expect(opened!.events.map((event) => event.seq)).toEqual([0, 1]);
      expect(contents((await store.load(id))!.messages)).toEqual(["user:one", "assistant:two"]);
      expect(await segmentNames(dir, id)).toHaveLength(2);
    });
  });
});

describe("append-only history", () => {
  test("refuses a save that does not overlap the stored tail and commits nothing", async () => {
    await withDir(async (dir) => {
      const id = "diverged";
      const store = createFileStore(dir);
      await store.save(record(id, "one", 1, [
        { role: "user", content: "one" },
        { role: "assistant", content: "two" },
      ]));
      const beforeNames = await segmentNames(dir, id);
      const beforeHeader = await fs.readFile(join(dir, id, "header.json"), "utf8");

      // No suffix of the stored history equals this prefix: a rewrite, not an append.
      const disjoint = await rejection(() => store.save(record(id, "one", 2, [
        { role: "user", content: "other" },
        { role: "assistant", content: "reply" },
      ])));
      expect(String(disjoint)).toContain("session history diverged");
      // Editing an already committed message is the same violation.
      const edited = await rejection(() => store.save(record(id, "one", 3, [
        { role: "user", content: "one" },
        { role: "assistant", content: "CHANGED" },
      ])));
      expect(String(edited)).toContain("session history diverged");

      expect(await segmentNames(dir, id)).toEqual(beforeNames);
      expect(await fs.readFile(join(dir, id, "header.json"), "utf8")).toBe(beforeHeader);
      expect(contents((await store.load(id))!.messages)).toEqual(["user:one", "assistant:two"]);
    });
  });
});

describe("usage deltas", () => {
  test("appends only the growth of usage and never a negative event", async () => {
    await withDir(async (dir) => {
      const id = "usage-1";
      const store = createFileStore(dir);
      const messages: Message[] = [{ role: "user", content: "hi" }];
      const base: SessionRecord = {
        ...record(id, "hi", 1, messages),
        usage: { promptTokens: 10, completionTokens: 5 },
      };
      await store.save(base);
      await store.save({ ...base, updatedAt: 2, usage: { promptTokens: 30, completionTokens: 20 } });

      let opened = await store.open(id);
      const usageEvents = opened!.events.filter((event) => event.type === "usage");
      expect(usageEvents.map((event) => event.type === "usage" && event.data)).toEqual([
        { promptTokens: 10, completionTokens: 5 },
        { promptTokens: 20, completionTokens: 15 },
      ]);
      expect((await store.load(id))?.usage).toEqual({ promptTokens: 30, completionTokens: 20 });

      // A caller that hands back an older total must not rewind the log.
      await store.save({ ...base, updatedAt: 3, usage: { promptTokens: 5, completionTokens: 1 } });
      opened = await store.open(id);
      expect(opened!.events.filter((event) => event.type === "usage")).toHaveLength(2);
      for (const event of opened!.events) {
        if (event.type !== "usage") continue;
        expect(event.data.promptTokens).toBeGreaterThanOrEqual(0);
        expect(event.data.completionTokens).toBeGreaterThanOrEqual(0);
      }
      expect((await store.load(id))?.usage).toEqual({ promptTokens: 30, completionTokens: 20 });
    });
  });
});

describe("usage across a resume", () => {
  /** A transport that answers once, reporting the tokens that request used. */
  function answered(promptTokens: number, completionTokens: number): Transport {
    const answer =
      "data: " + JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] }) + "\n\n";
    const usage =
      "data: " +
      JSON.stringify({
        choices: [],
        usage: {
          prompt_tokens: promptTokens,
          completion_tokens: completionTokens,
          total_tokens: promptTokens + completionTokens,
        },
      }) +
      "\n\n";
    return {
      async stream() {
        return (async function* () {
          yield answer + usage + "data: [DONE]\n\n";
        })();
      },
    };
  }

  test("a resumed session saves the running usage total, not just the new turn", async () => {
    await withDir(async (dir) => {
      const id = "resume-usage";
      const store = createFileStore(dir);
      // The saved session already recorded 100/50.
      await store.save({
        id,
        title: "before",
        createdAt: 1,
        updatedAt: 1,
        usage: { promptTokens: 100, completionTokens: 50 },
        messages: [
          { role: "user", content: "before" },
          { role: "assistant", content: "ok" },
        ],
      });

      // A new process: load the record, then resume an agent the way App.ensureAgent does.
      const loaded = await store.load(id);
      const agent = new Agent("system", "/tmp", { transport: answered(20, 10) });
      agent.resume(loaded!.messages, loaded!.usage);
      const apiKey = config.apiKey;
      config.apiKey = "test-key";
      try {
        await agent.run("after", () => {});
      } finally {
        config.apiKey = apiKey;
      }
      expect(agent.usage).toEqual({ promptTokens: 120, completionTokens: 60 });

      // Persisting what the UI persists: the agent's running counters, not a per-turn total.
      await store.save({
        id,
        title: loaded!.title,
        createdAt: loaded!.createdAt,
        updatedAt: 2,
        messages: agent.messages.filter((message) => message.role !== "system"),
        usage: agent.usage,
      });
      const reopened = await store.open(id);
      expect(reopened!.view.usage).toEqual({ promptTokens: 120, completionTokens: 60 });
      const usageEvents = reopened!.events.filter((event) => event.type === "usage");
      expect(usageEvents.map((event) => (event.type === "usage" ? event.data : null))).toEqual([
        { promptTokens: 100, completionTokens: 50 },
        { promptTokens: 20, completionTokens: 10 },
      ]);
      expect((await store.load(id))?.usage).toEqual({ promptTokens: 120, completionTokens: 60 });
    });
  });
});

describe("boundaries", () => {
  test("round-trips an empty session, with no segment while it has no facts", async () => {
    await withDir(async (dir) => {
      const id = "empty-1";
      const store = createFileStore(dir);
      await store.save(record(id, "", 1, []));

      const loaded = await store.load(id);
      expect(loaded?.messages).toEqual([]);
      expect(loaded?.title).toBe("新会话");
      expect(loaded?.usage === undefined).toBe(true);
      expect(await fs.exists(join(dir, id, "header.json"))).toBe(true);
      expect(await fs.exists(join(dir, id, "log"))).toBe(false);

      // A title the projection does not already imply becomes a title/set event.
      await store.save(record(id, "空会话", 2, []));
      expect((await store.load(id))?.title).toBe("空会话");
      expect((await store.list()).map((summary) => summary.title)).toEqual(["空会话"]);
    });
  });

  test("rejects illegal ids before touching the directory", async () => {
    await withDir(async (dir) => {
      const store = createFileStore(dir);
      const badIds = ["", "../escape", "a/b", "a\\b", "with space", "a".repeat(129)];
      for (const id of badIds) {
        const saved = await rejection(() => store.save(record(id, "x", 1, [{ role: "user", content: "x" }])));
        expect(saved instanceof TypeError).toBe(true);
        expect(String(saved)).toContain("invalid session id");
        const loaded = await rejection(() => store.load(id));
        expect(loaded instanceof TypeError).toBe(true);
        expect(String(loaded)).toContain("invalid session id");
        const appended = await rejection(() => store.append(id, [userMessage("x")]));
        expect(appended instanceof TypeError).toBe(true);
        expect(String(appended)).toContain("invalid session id");
      }
      // Nothing was written, and nothing escaped the session root.
      expect(await fs.readdir(dir)).toEqual([]);
      expect(await fs.exists(join(dir, "..", "escape"))).toBe(false);
    });
  });

  test("lets an explicit title win over the first prompt and keeps the list in sync", async () => {
    await withDir(async (dir) => {
      const id = "title-1";
      const store = createFileStore(dir);
      const messages: Message[] = [{ role: "user", content: "第一条用户消息" }];
      await store.save(record(id, "第一条用户消息", 1, messages));
      expect((await store.list())[0].title).toBe("第一条用户消息");

      await store.append(id, [titleSet("显式标题")]);
      expect((await store.load(id))?.title).toBe("显式标题");
      expect((await store.list()).map((summary) => summary.title)).toEqual(["显式标题"]);
      const opened = await store.open(id);
      expect(opened?.header.title).toBe("显式标题");

      // A save that repeats the projected title adds no second title/set event.
      await store.save(record(id, "显式标题", 2, messages));
      expect((await store.open(id))!.events.filter((event) => event.type === "title/set")).toHaveLength(1);
      // An empty record title must not erase the explicit one.
      await store.save(record(id, "", 3, messages));
      expect((await store.load(id))?.title).toBe("显式标题");
      expect((await store.list()).map((summary) => summary.title)).toEqual(["显式标题"]);
    });
  });
});
