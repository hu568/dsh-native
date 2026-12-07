/**
 * Session storage: the file layout, the append-only segments, the v0 migration,
 * a crash tail, and crash repair. Pure storage — no UI, no model, no network.
 */

import { describe, expect, test } from "nsh/test";
import fs from "fs/promises";
import { join } from "path";
import { appRoot } from "../src/paths";
import { createFileStore, createMemoryStore } from "../src/session-store";
import { assistantMessage, userMessage } from "../src/session-log";
import type { SessionRecord } from "../src/session-log";
import type { Message, ToolCall } from "../src/model";

const BASE = join(appRoot(), "TMP/session-store-test");

/** Deletes a file tree with the few calls nsh's `fs/promises` has. */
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

/** A clean directory for one test, so tests never share a root. */
async function fresh(name: string): Promise<string> {
  const dir = join(BASE, name);
  await remove(dir);
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

/** A stored record with one user message. */
function record(id: string, title: string, at: number, messages: Message[]): SessionRecord {
  return { id, title, createdAt: at, updatedAt: at, messages };
}

/** The text of one committed segment. */
async function segment(dir: string, id: string, firstSeq: number): Promise<string> {
  return fs.readFile(join(dir, id, "log", String(firstSeq).padStart(8, "0") + ".jsonl"), "utf8");
}

/** The segment names a session has, sorted. */
async function segments(dir: string, id: string): Promise<string[]> {
  const names = await fs.readdir(join(dir, id, "log"));
  return names.filter((name) => name.endsWith(".jsonl")).sort();
}

/** One `Message` per line of a conversation, for terse assertions. */
function contents(messages: readonly Message[]): string[] {
  return messages.map((message) => message.role + ":" + message.content);
}

describe("save and load", () => {
  test("round-trips messages, title and timestamps through a file store", async () => {
    const dir = await fresh("roundtrip");
    const store = createFileStore(dir);
    const session = record("s1", "a title", 10, [
      { role: "user", content: "hello" },
      { role: "assistant", content: "hi" },
    ]);
    await store.save(session);
    const loaded = await store.load("s1");
    expect(loaded === null).toBe(false);
    expect(contents(loaded!.messages)).toEqual(["user:hello", "assistant:hi"]);
    expect(loaded!.title).toBe("a title");
    expect(loaded!.createdAt).toBe(10);
    // A v1 session is a directory with a header and one segment.
    expect(await fs.exists(join(dir, "s1", "header.json"))).toBe(true);
    expect(await segments(dir, "s1")).toEqual(["00000000.jsonl"]);
    await remove(dir);
  });

  test("keeps what was saved, as a copy", async () => {
    const store = createMemoryStore();
    const session = record("m1", "hello", 1, [{ role: "user", content: "hello" }]);
    await store.save(session);
    session.title = "mutated";
    session.messages.push({ role: "user", content: "later" });
    const loaded = await store.load("m1");
    expect(loaded?.title).toBe("hello");
    expect(contents(loaded!.messages)).toEqual(["user:hello"]);
  });

  test("gives null for an id it does not have", async () => {
    const dir = await fresh("missing");
    const store = createFileStore(dir);
    expect(await store.load("nothing")).toBeNull();
    await remove(dir);
  });

  test("a memory store behaves like a file store", async () => {
    const dir = await fresh("parity");
    const file = createFileStore(dir);
    const memory = createMemoryStore();
    const session = record("p1", "parity", 5, [{ role: "user", content: "one" }]);
    await file.save(session);
    await memory.save(session);
    await file.save({ ...session, updatedAt: 6, messages: [...session.messages, { role: "assistant", content: "two" }] });
    await memory.save({ ...session, updatedAt: 6, messages: [...session.messages, { role: "assistant", content: "two" }] });
    const fromFile = await file.load("p1");
    const fromMemory = await memory.load("p1");
    expect(contents(fromMemory!.messages)).toEqual(contents(fromFile!.messages));
    expect(fromMemory!.title).toBe(fromFile!.title);
    expect((await memory.list()).map((summary) => summary.id)).toEqual((await file.list()).map((summary) => summary.id));
    await remove(dir);
  });
});

describe("append-only segments", () => {
  test("each save writes only the new events, and earlier segments never change", async () => {
    const dir = await fresh("incremental");
    const store = createFileStore(dir);
    // The title equals the projection of the first prompt, so these saves add
    // messages only (a differing title would add one `title/set` event).
    const session = record("i1", "one", 1, [{ role: "user", content: "one" }]);
    await store.save(session);
    const first = await segment(dir, "i1", 0);
    await store.save({ ...session, updatedAt: 2, messages: [...session.messages, { role: "assistant", content: "two" }] });
    await store.save({
      ...session,
      updatedAt: 3,
      messages: [...session.messages, { role: "assistant", content: "two" }, { role: "user", content: "three" }],
    });
    expect(await segments(dir, "i1")).toEqual(["00000000.jsonl", "00000001.jsonl", "00000002.jsonl"]);
    expect(await segment(dir, "i1", 0)).toBe(first);
    expect((await segment(dir, "i1", 1)).trim().endsWith("}")).toBe(true);
    // The second segment holds exactly the event added by the second save.
    const second = JSON.parse((await segment(dir, "i1", 1)).trim()) as { seq: number; type: string };
    expect(second.seq).toBe(1);
    expect(second.type).toBe("assistant/message");
    const loaded = await store.load("i1");
    expect(contents(loaded!.messages)).toEqual(["user:one", "assistant:two", "user:three"]);
    await remove(dir);
  });

  test("aligns a trimmed suffix instead of duplicating or losing history", async () => {
    const dir = await fresh("alignment");
    const store = createFileStore(dir);
    const all: Message[] = [
      { role: "user", content: "a" },
      { role: "assistant", content: "b" },
      { role: "user", content: "c" },
    ];
    await store.save(record("a1", "a", 1, all));
    // trimHistory dropped "a" from the front and the reply "d" arrived.
    await store.save(record("a1", "a", 2, [...all.slice(1), { role: "assistant", content: "d" }]));
    const loaded = await store.load("a1");
    expect(contents(loaded!.messages)).toEqual(["user:a", "assistant:b", "user:c", "assistant:d"]);
    const events = (await store.open("a1"))!.events;
    expect(events.map((event) => event.seq)).toEqual([0, 1, 2, 3]);
    await remove(dir);
  });

  test("refuses a save that rewrites history", async () => {
    const dir = await fresh("diverged");
    const store = createFileStore(dir);
    await store.save(record("d1", "diverged", 1, [{ role: "user", content: "one" }, { role: "assistant", content: "two" }]));
    await expect(
      store.save(record("d1", "diverged", 2, [{ role: "user", content: "one" }, { role: "assistant", content: "CHANGED" }])),
    ).rejects.toThrow("session history diverged: d1");
    // Nothing was committed by the refused save.
    expect(await segments(dir, "d1")).toEqual(["00000000.jsonl"]);
    await remove(dir);
  });

  test("records only the growth of usage, and a growing title once", async () => {
    const store = createMemoryStore();
    const session: SessionRecord = {
      ...record("u1", "usage", 1, [{ role: "user", content: "hi" }]),
      usage: { promptTokens: 10, completionTokens: 5 },
    };
    await store.save(session);
    await store.save({ ...session, updatedAt: 2, usage: { promptTokens: 30, completionTokens: 20 } });
    expect((await store.load("u1"))?.usage).toEqual({ promptTokens: 30, completionTokens: 20 });
    const events = (await store.open("u1"))!.events;
    expect(events.filter((event) => event.type === "usage").map((event) => event.data)).toEqual([
      { promptTokens: 10, completionTokens: 5 },
      { promptTokens: 20, completionTokens: 15 },
    ]);
    // A title the caller changes later is one `title/set` event, and the header follows it.
    await store.save({ ...session, updatedAt: 3, title: "renamed" });
    const reopened = await store.open("u1");
    expect(reopened?.header.title).toBe("renamed");
    expect(reopened?.view.title).toBe("renamed");
  });

  test("keeps createdAt from the first write and takes updatedAt from the save", async () => {
    const store = createMemoryStore();
    await store.save(record("c1", "created", 100, [{ role: "user", content: "x" }]));
    await store.save(record("c1", "created", 200, [{ role: "user", content: "x" }, { role: "user", content: "y" }]));
    const loaded = await store.load("c1");
    expect(loaded?.createdAt).toBe(100);
    expect(loaded?.updatedAt).toBe(200);
  });
});

describe("list and latest", () => {
  test("reads only headers, so a broken segment still lists", async () => {
    const dir = await fresh("list-header");
    const store = createFileStore(dir);
    const session = record("l1", "listed title", 1, [{ role: "user", content: "one" }]);
    await store.save(session);
    await store.save({ ...session, updatedAt: 2, messages: [...session.messages, { role: "assistant", content: "two" }] });
    // Break the first segment (the middle one, with a second segment after it).
    await fs.writeFile(join(dir, "l1", "log", "00000000.jsonl"), "{not json\n");
    const summaries = await store.list();
    expect(summaries.map((summary) => summary.id)).toEqual(["l1"]);
    expect(summaries[0].title).toBe("listed title");
    await expect(store.load("l1")).rejects.toThrow(TypeError);
    await remove(dir);
  });

  test("lists newest first and finds the latest by id", async () => {
    const dir = await fresh("latest");
    const store = createFileStore(dir);
    await store.save(record("old", "old", 1, []));
    await store.save(record("new", "new", 2, []));
    expect((await store.list()).map((summary) => summary.title)).toEqual(["new", "old"]);
    expect((await store.latest())?.id).toBe("new");
    await remove(dir);
  });
});

describe("the v0 format", () => {
  test("migrates an old whole-file record and deletes it", async () => {
    const dir = await fresh("migrate");
    const legacy: SessionRecord = {
      id: "v0",
      title: "old custom title",
      createdAt: 7,
      updatedAt: 9,
      messages: [{ role: "user", content: "hello" }, { role: "assistant", content: "hi" }],
    };
    await fs.writeFile(join(dir, "v0.json"), JSON.stringify(legacy));
    const store = createFileStore(dir);
    const loaded = await store.load("v0");
    expect(contents(loaded!.messages)).toEqual(["user:hello", "assistant:hi"]);
    expect(loaded!.title).toBe("old custom title");
    expect(loaded!.createdAt).toBe(7);
    expect(await fs.exists(join(dir, "v0.json"))).toBe(false);
    expect(await segments(dir, "v0")).toEqual(["00000000.jsonl"]);
    // Listed once, and a second save appends to the migrated log.
    expect((await store.list()).map((summary) => summary.id)).toEqual(["v0"]);
    await store.save({ ...legacy, updatedAt: 10, messages: [...legacy.messages, { role: "user", content: "again" }] });
    expect(contents((await store.load("v0"))!.messages)).toEqual(["user:hello", "assistant:hi", "user:again"]);
    await remove(dir);
  });

  test("lists an unmigrated v0 file without migrating it, and ignores a torn write", async () => {
    const dir = await fresh("legacy-list");
    const legacy = record("still-v0", "legacy", 3, [{ role: "user", content: "hi" }]);
    await fs.writeFile(join(dir, "still-v0.json"), JSON.stringify(legacy));
    await fs.writeFile(join(dir, "half.json.tmp"), "{");
    const store = createFileStore(dir);
    const summaries = await store.list();
    expect(summaries.map((summary) => summary.id)).toEqual(["still-v0"]);
    expect(summaries[0].title).toBe("legacy");
    expect(await fs.exists(join(dir, "still-v0.json"))).toBe(true);
    await remove(dir);
  });

  test("prefers a v1 directory over an old file with the same id", async () => {
    const dir = await fresh("v1-wins");
    const store = createFileStore(dir);
    await store.save(record("w1", "v1 title", 5, [{ role: "user", content: "new" }]));
    await fs.writeFile(join(dir, "w1.json"), JSON.stringify(record("w1", "v0 title", 1, [{ role: "user", content: "old" }])));
    const summaries = await store.list();
    expect(summaries.map((summary) => summary.title)).toEqual(["v1 title"]);
    expect(contents((await store.load("w1"))!.messages)).toEqual(["user:new"]);
    await remove(dir);
  });
});

describe("a crash tail", () => {
  test("drops a half-written last line, keeps the complete prefix, and renames the file", async () => {
    const dir = await fresh("torn");
    const store = createFileStore(dir);
    const session = record("t1", "one", 1, [{ role: "user", content: "one" }]);
    await store.save(session);
    await store.save({ ...session, updatedAt: 2, messages: [...session.messages, { role: "assistant", content: "two" }] });
    // Half a JSON line, as a crash between two writes leaves it.
    const path = join(dir, "t1", "log", "00000001.jsonl");
    const text = await fs.readFile(path, "utf8");
    await fs.writeFile(path, text.slice(0, text.length - 12));
    const loaded = await store.load("t1");
    expect(contents(loaded!.messages)).toEqual(["user:one"]);
    expect(await fs.exists(path)).toBe(false);
    expect(await fs.exists(path + ".torn")).toBe(true);
    // The recovered session keeps appending where the complete prefix ended.
    await store.save({ ...session, updatedAt: 3, messages: [...session.messages, { role: "assistant", content: "two" }] });
    expect(contents((await store.load("t1"))!.messages)).toEqual(["user:one", "assistant:two"]);
    await remove(dir);
  });

  test("refuses a session whose middle segment is damaged", async () => {
    const dir = await fresh("middle");
    const store = createFileStore(dir);
    const session = record("b1", "broken", 1, [{ role: "user", content: "one" }]);
    await store.save(session);
    await store.save({ ...session, updatedAt: 2, messages: [...session.messages, { role: "assistant", content: "two" }] });
    await fs.writeFile(join(dir, "b1", "log", "00000000.jsonl"), "not an event\n");
    await expect(store.load("b1")).rejects.toThrow(TypeError);
    // The list still works: it never reads segments.
    expect((await store.list()).map((summary) => summary.id)).toEqual(["b1"]);
    await remove(dir);
  });
});

describe("crash repair", () => {
  const call: ToolCall = { id: "call-1", type: "function", function: { name: "bash", arguments: "{}" } };

  test("closes an open tool call, records the recovery, and stays idempotent", async () => {
    const dir = await fresh("repair");
    const store = createFileStore(dir);
    await store.append("r1", [userMessage("run it"), assistantMessage("", [call])]);
    const repaired = await store.load("r1");
    const tool = repaired!.messages.at(-1);
    expect(tool?.role).toBe("tool");
    expect(tool?.tool_call_id).toBe("call-1");
    expect(tool?.content).toContain("TOOL_OUTCOME_UNKNOWN");
    const events = (await store.open("r1"))!.events;
    expect(events.filter((event) => event.type === "session/recovered")).toHaveLength(1);
    // The repair is on disk: a second open adds no second recovery event.
    const again = (await store.open("r1"))!.events;
    expect(again.length).toBe(events.length);
    expect(again.filter((event) => event.type === "session/recovered")).toHaveLength(1);
    await remove(dir);
  });

  test("repairs a session read back from disk, not just one in memory", async () => {
    const dir = await fresh("repair-disk");
    const first = createFileStore(dir);
    await first.append("r2", [userMessage("go"), assistantMessage("", [call])]);
    // A fresh store instance = a fresh process: the repair must come from the log.
    const second = createFileStore(dir);
    const loaded = await second.load("r2");
    expect(loaded!.messages.at(-1)?.content).toContain("TOOL_OUTCOME_UNKNOWN");
    const events = (await second.open("r2"))!.events;
    expect(events.map((event) => event.seq)).toEqual(events.map((_, index) => index));
    await remove(dir);
  });
});

describe("concurrent writes", () => {
  test("serializes appends to one id: distinct seqs, no segment overwritten", async () => {
    const dir = await fresh("concurrent");
    const store = createFileStore(dir);
    await store.append("z1", [userMessage("first")]);
    await Promise.all([
      store.append("z1", [userMessage("second")]),
      store.append("z1", [userMessage("third")]),
    ]);
    const events = (await store.open("z1"))!.events;
    expect(events.map((event) => event.seq)).toEqual([0, 1, 2]);
    expect(contents((await store.load("z1"))!.messages)).toEqual(["user:first", "user:second", "user:third"]);
    expect(await segments(dir, "z1")).toEqual(["00000000.jsonl", "00000001.jsonl", "00000002.jsonl"]);
    await remove(dir);
  });

  test("two saves of the same record do not duplicate events", async () => {
    const dir = await fresh("concurrent-save");
    const store = createFileStore(dir);
    const session = record("z2", "one", 1, [{ role: "user", content: "one" }]);
    await Promise.all([store.save(session), store.save(session)]);
    const events = (await store.open("z2"))!.events;
    expect(events.map((event) => event.seq)).toEqual([0]);
    await remove(dir);
  });
});
