import { describe, expect, test } from "nsh/test";
import { join } from "path";
import { createFileStore, createMemoryStore, newSessionId, titleFor } from "../src/session";
import { deriveStats, titleSet, usageEvent } from "../src/session-log";
import { appRoot } from "../src/paths";
import type { SessionRecord } from "../src/session";

function record(id: string, title: string, at: number): SessionRecord {
  return { id, title, createdAt: at, updatedAt: at, messages: [{ role: "user", content: title }] };
}

/** A directory of its own, so cases never share a segment directory. */
function scratchDir(): string {
  return join(appRoot(), "TMP/session-facade-tests", newSessionId());
}

describe("session store", () => {
  test("keeps what was saved, as a copy", async () => {
    const store = createMemoryStore();
    const session = record(newSessionId(), "hello", 1);
    await store.save(session);
    session.title = "mutated";
    const loaded = await store.load(session.id);
    expect(loaded?.title).toBe("hello");
  });

  test("lists the newest first and finds it", async () => {
    const store = createMemoryStore();
    await store.save(record(newSessionId(), "old", 1));
    const newer = record(newSessionId(), "new", 2);
    await store.save(newer);
    const summaries = await store.list();
    expect(summaries.map((s) => s.title)).toEqual(["new", "old"]);
    expect((await store.latest())?.id).toBe(newer.id);
  });

  test("gives null for an id it does not have", async () => {
    const store = createMemoryStore();
    expect(await store.load("missing")).toBeNull();
  });

  test("rejects an id a path cannot hold", async () => {
    const store = createMemoryStore();
    for (const id of ["../escape", "", "a".repeat(129)]) {
      let error: unknown;
      try {
        await store.open(id);
      } catch (err) {
        error = err;
      }
      expect(error instanceof Error).toBe(true);
      expect(String(error)).toContain("invalid session id");
    }
  });

  test("round-trips messages and usage through a file store", async () => {
    const store = createFileStore(scratchDir());
    const id = newSessionId();
    const session: SessionRecord = {
      id,
      title: "first question",
      createdAt: 10,
      updatedAt: 20,
      usage: { promptTokens: 10, completionTokens: 5 },
      messages: [
        { role: "user", content: "first question" },
        { role: "assistant", content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "read", arguments: "{}" } }] },
        { role: "tool", content: "hello", tool_call_id: "c1" },
        { role: "assistant", content: "done" },
      ],
    };
    await store.save(session);
    const loaded = await store.load(id);
    expect(loaded?.messages).toEqual(session.messages);
    expect(loaded?.usage).toEqual({ promptTokens: 10, completionTokens: 5 });
    expect(loaded?.createdAt).toBe(10);
  });

  test("appends a trimmed suffix without losing the messages already committed", async () => {
    const store = createFileStore(scratchDir());
    const id = newSessionId();
    const full: SessionRecord = {
      id,
      title: "u1",
      createdAt: 1,
      updatedAt: 1,
      messages: [
        { role: "user", content: "u1" },
        { role: "assistant", content: "a1" },
        { role: "user", content: "u2" },
        { role: "assistant", content: "a2" },
      ],
    };
    await store.save(full);
    // The UI hands back the trimmed history plus the new turn, as it would after
    // a long conversation: only the tail overlaps what is already stored.
    await store.save({
      ...full,
      updatedAt: 2,
      messages: [
        { role: "user", content: "u2" },
        { role: "assistant", content: "a2" },
        { role: "user", content: "u3" },
      ],
    });
    const loaded = await store.load(id);
    expect(loaded?.messages.map((message) => message.content)).toEqual(["u1", "a1", "u2", "a2", "u3"]);
  });

  test("appends a new turn to a full history without duplicating it", async () => {
    const store = createFileStore(scratchDir());
    const id = newSessionId();
    const first: SessionRecord = {
      id,
      title: "u1",
      createdAt: 1,
      updatedAt: 1,
      messages: [{ role: "user", content: "u1" }, { role: "assistant", content: "a1" }],
    };
    await store.save(first);
    // The UI hands back the whole history plus the new turn: nothing overlaps
    // unless the stored tail lines up with the incoming head.
    await store.save({
      ...first,
      updatedAt: 2,
      messages: [
        { role: "user", content: "u1" },
        { role: "assistant", content: "a1" },
        { role: "user", content: "u2" },
        { role: "assistant", content: "a2" },
      ],
    });
    const loaded = await store.load(id);
    expect(loaded?.messages.map((message) => message.content)).toEqual(["u1", "a1", "u2", "a2"]);
    const opened = await store.open(id);
    expect(opened?.events.map((event) => event.type)).toEqual([
      "user/message",
      "assistant/message",
      "user/message",
      "assistant/message",
    ]);
  });

  test("projects usage and an explicit title from appended events", async () => {
    const store = createFileStore(scratchDir());
    const id = newSessionId();
    await store.save(record(id, "hello", 1));
    await store.append(id, [usageEvent(2, 3), titleSet("renamed")]);
    const loaded = await store.load(id);
    expect(loaded?.title).toBe("renamed");
    expect(loaded?.usage).toEqual({ promptTokens: 2, completionTokens: 3 });
    const opened = await store.open(id);
    expect(opened).not.toBeNull();
    expect(deriveStats(opened!.view).userMessages).toBe(1);
    expect(opened!.events.map((event) => event.type)).toContain("usage");
  });

  test("rejects a save that rewrites committed history instead of extending it", async () => {
    const store = createFileStore(scratchDir());
    const id = newSessionId();
    await store.save({
      id,
      title: "u1",
      createdAt: 1,
      updatedAt: 1,
      messages: [{ role: "user", content: "u1" }, { role: "assistant", content: "a1" }],
    });
    let error: unknown;
    try {
      await store.save({
        id,
        title: "u1",
        createdAt: 1,
        updatedAt: 2,
        messages: [{ role: "user", content: "edited in place" }, { role: "assistant", content: "a1" }],
      });
    } catch (err) {
      error = err;
    }
    expect(error instanceof Error).toBe(true);
    expect(String(error)).toContain("diverged");
  });
});

describe("titleFor", () => {
  test("takes the first words of the first user message", () => {
    expect(titleFor([{ role: "system", content: "s" }, { role: "user", content: "  fix the build\nplease" }])).toBe(
      "fix the build",
    );
  });

  test("falls back when there is no user message", () => {
    expect(titleFor([{ role: "system", content: "s" }])).toBe("新会话");
  });
});
