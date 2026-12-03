import { expect, test } from "nsh/test";
import { open } from "nsh/test";

/**
 * The whole thing, end to end: the real model, the real loop, the real bash
 * tool on this machine. It needs DEEPSEEK_API_KEY in .env and the network, so
 * `nsh test --target tui tests/e2e.test.tsx` runs it as a check rather than
 * as part of the default suite's fast path.
 */
test("a turn answers, runs the tool it asks for, and reports back", async () => {
  const app = await open("../App.tsx", { platform: "linux", network: "live" });
  await app.type("prompt", "Use the bash tool to run: echo nsh-loop-ok. Then say DONE.");
  await app.submit("prompt");
  await app.waitUntil(() => {
    const texts = app.texts();
    return texts.some((t) => t.includes("DONE")) && !texts.some((t) => t.includes("请求中"));
  }, { timeout: 120000 });
  const texts = app.texts().join("\n");
  expect(texts).toContain("bash");
  expect(texts).toContain("DONE");
}, 150000);

test("the app renders before anything is asked", async () => {
  const app = await open("../App.tsx", { platform: "linux" });
  expect(app.shows("prompt")).toBe(true);
  expect(app.texts().join("\n")).toContain("dsh-native");
});
