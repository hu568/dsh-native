import { expect, open, test } from "nsh/test";
import { parseMarkdown, firstLine } from "../src/ui/markdown";

/**
 * The screen as a user meets it: the header, the prompt, a turn that fails
 * cleanly without a key, and the keys that start and reload a conversation.
 */

test("renders the header and the prompt", async () => {
  const app = await open("../App.tsx", { platform: "linux" });
  expect(app.shows("prompt")).toBe(true);
  const texts = app.texts().join("\n");
  expect(texts).toContain("dsh-native");
  expect(texts).toContain("Enter 发送 · Ctrl+O 中断 · Ctrl+N 新会话 · Ctrl+L 载入最近 · Ctrl+P 切换会话");
});

test("a submitted message shows, and a failure is a message rather than a crash", async () => {
  const app = await open("../App.tsx", { platform: "linux" });
  await app.type("prompt", "第一个问题");
  await app.submit("prompt");
  await app.waitUntil(() => app.texts().some((t) => t.includes("第一个问题")), { timeout: 5000 });
  // Without a key or the network the turn ends in an error line; the app stays usable.
  await app.waitUntil(
    () => app.texts().some((t) => t.includes("请求失败") || t.includes("no API key")),
    { timeout: 5000 },
  );
  expect(app.shows("prompt")).toBe(true);
});

test("ctrl+n starts a new conversation and ctrl+l brings the last one back", async () => {
  const app = await open("../App.tsx", { platform: "linux" });
  await app.type("prompt", "记住这句话");
  await app.submit("prompt");
  await app.waitUntil(() => app.texts().some((t) => t.includes("记住这句话")), { timeout: 5000 });
  await app.waitUntil(() => app.texts().some((t) => t.includes("空闲")), { timeout: 5000 });

  await app.keyboard.press("ctrl+n");
  await app.waitUntil(() => !app.texts().some((t) => t.includes("记住这句话")), { timeout: 5000 });
  expect(app.texts().join("\n")).toContain("输入问题后按 Enter 发送。");

  await app.keyboard.press("ctrl+l");
  await app.waitUntil(() => app.texts().some((t) => t.includes("记住这句话")), { timeout: 5000 });
  expect(app.texts().join("\n")).toContain("已载入");
});

test("markdown splits fences, headings and bullets", () => {
  const blocks = parseMarkdown("# Title\n- one\n\n\u0060\u0060\u0060ts\nconst a = 1;\n\u0060\u0060\u0060\ntail");
  expect(blocks.map((b) => b.kind)).toEqual(["heading", "bullet", "text", "code", "text"]);
  expect(blocks[0].text).toBe("Title");
  expect(blocks[1].text).toBe("one");
  expect(blocks[3].text).toBe("const a = 1;");
  expect(blocks[3].lang).toBe("ts");
});

test("markdown leaves an unclosed fence open to the end", () => {
  const blocks = parseMarkdown("\u0060\u0060\u0060\na\nb");
  expect(blocks.every((b) => b.kind === "code")).toBe(true);
});

test("firstLine picks the first non-empty line and clips it", () => {
  expect(firstLine("\n\n  hello  \nworld")).toBe("  hello  ");
  expect(firstLine("x".repeat(100), 10)).toBe("x".repeat(10) + "…");
});
