import { describe, expect, test } from "nsh/test";
import { createMemoryStore, newSessionId, titleFor } from "../src/session";
import type { SessionRecord } from "../src/session";

function record(id: string, title: string, at: number): SessionRecord {
  return { id, title, createdAt: at, updatedAt: at, messages: [{ role: "user", content: title }] };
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
