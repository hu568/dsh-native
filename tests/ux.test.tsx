import { expect, open, test } from "nsh/test";
import fs from "fs/promises";
import { join } from "path";
import { appRoot } from "../src/paths";
import type { SessionRecord } from "../src/session";

/** The fixture's own session directory, outside the app's real one. */
function dir(): string {
  return join(appRoot(), ".sessions", "ui-test");
}

/** Removes a directory tree, because the store now keeps one directory per session. */
async function removeTree(path: string): Promise<void> {
  if (!(await fs.exists(path))) return;
  for (const entry of await fs.readdir(path, { withFileTypes: true })) {
    const child = join(path, entry.name);
    if (entry.isDirectory()) await removeTree(child);
    else await fs.unlink(child);
  }
  await fs.rmdir(path);
}

async function clean(): Promise<void> {
  await removeTree(dir());
}

/** Everything the store has written so far: v1 segment lines and legacy files. */
async function savedText(): Promise<string> {
  const root = dir();
  if (!(await fs.exists(root))) return "";
  const parts: string[] = [];
  for (const entry of await fs.readdir(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (!entry.isDirectory()) {
      if (entry.name.endsWith(".json")) parts.push(await fs.readFile(path, "utf8"));
      continue;
    }
    const log = join(path, "log");
    if (!(await fs.exists(log))) continue;
    for (const name of await fs.readdir(log)) parts.push(await fs.readFile(join(log, name), "utf8"));
  }
  return parts.join("\n");
}

function record(id: string, title: string, at: number): SessionRecord {
  return {
    id,
    title,
    createdAt: at,
    updatedAt: at,
    messages: [
      { role: "user", content: title },
      { role: "assistant", content: "来自" + title },
    ],
  };
}

const stream = (body: string) => ({ status: 200, headers: { "content-type": "text/event-stream" }, body });
const chunk = (payload: unknown) => "data: " + JSON.stringify(payload) + "\n\n";

test("ctrl+p lists the saved sessions and loads the one chosen", async () => {
  await clean();
  await fs.mkdir(dir(), { recursive: true });
  const now = Date.now();
  await fs.writeFile(join(dir(), "sess-a.json"), JSON.stringify(record("sess-a", "第一个会话", now - 3_600_000)));
  await fs.writeFile(join(dir(), "sess-b.json"), JSON.stringify(record("sess-b", "第二个会话", now)));

  const app = await open("./session_fixture.tsx", { platform: "linux" });
  await app.keyboard.press("ctrl+p");
  await app.waitUntil(() => app.texts().some((text) => text.includes("第一个会话")), { timeout: 5000 });
  expect(app.shows("session-sess-a")).toBe(true);
  expect(app.shows("session-sess-b")).toBe(true);

  await app.press("session-sess-b");
  await app.waitUntil(() => app.texts().some((text) => text.includes("已载入 第二个会话")), { timeout: 5000 });
  const texts = app.texts().join("\n");
  expect(texts).toContain("第二个会话");
  expect(texts).toContain("来自第二个会话");
  await clean();
});

test("a tool result is saved before the turn ends", async () => {
  await clean();
  await fs.mkdir(dir(), { recursive: true });
  let requests = 0;
  const toolCall =
    chunk({
      choices: [
        {
          delta: {
            tool_calls: [
              {
                index: 0,
                id: "call_1",
                type: "function",
                function: { name: "read", arguments: '{"path":"README.md"}' },
              },
            ],
          },
        },
      ],
    }) +
    chunk({ choices: [{ delta: {}, finish_reason: "tool_calls" }] }) +
    "data: [DONE]\n\n";
  const final = chunk({ choices: [{ delta: { content: "完成" }, finish_reason: "stop" }] }) + "data: [DONE]\n\n";

  const app = await open("./session_fixture.tsx", {
    platform: "linux",
    network: {
      "POST https://api.deepseek.com/chat/completions": () => {
        requests += 1;
        if (requests === 1) return stream(toolCall);
        // Keep the turn open long enough to see the mid-turn save.
        return { ...stream(final), delay: 900 };
      },
    },
  });
  await app.type("prompt", "读一下");
  await app.submit("prompt");

  let saved = "";
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    await app.wait(50);
    if (!(await fs.exists(dir()))) continue;
    saved = await savedText();
    if (saved.includes('"type":"tool/result"')) break;
  }
  expect(saved).toContain('"type":"tool/result"');
  await app.waitUntil(() => app.texts().some((text) => text.includes("完成")), { timeout: 10000 });
  // The final save waits for the turn: let it finish before removing the folder.
  await app.waitUntil(() => app.texts().some((text) => text.includes("空闲")), { timeout: 10000 });
  await clean();
});
