/**
 * The credential-reference seam as pure logic: the reference grammar, the
 * value invariant, and the order in which the layers answer.
 *
 * Node's own runner, because none of this touches a file or an engine. Run:
 * `npm run test:unit`.
 */

import { describe, test } from "node:test";
import assert from "node:assert/strict";

import {
  credentialRef,
  isCredentialRefName,
  maskCredential,
  normalizeApiKey,
  resolveSecret,
} from "../../src/secrets.ts";

describe("credentialRef", () => {
  test("accepts a POSIX identifier", () => {
    assert.equal(credentialRef("DEEPSEEK_API_KEY"), "DEEPSEEK_API_KEY");
    assert.equal(credentialRef("_a1"), "_a1");
  });

  test("refuses anything else, and says what the grammar is", () => {
    for (const bad of ["", "1ABC", "A-B", "A B", "a/b", "a.b", "Ä"]) {
      assert.throws(() => credentialRef(bad), /must match/);
    }
  });

  test("isCredentialRefName answers without throwing", () => {
    assert.equal(isCredentialRefName("OPENAI_API_KEY"), true);
    assert.equal(isCredentialRefName("openai-api-key"), false);
    assert.equal(isCredentialRefName(""), false);
  });
});

describe("normalizeApiKey", () => {
  test("trims a padded key", () => {
    assert.deepEqual(normalizeApiKey("  sk-abc\t"), { ok: true, value: "sk-abc" });
  });

  test("an empty or blank key is empty", () => {
    assert.deepEqual(normalizeApiKey(""), { ok: false, reason: "empty" });
    assert.deepEqual(normalizeApiKey("   "), { ok: false, reason: "empty" });
  });

  test("a value no HTTP header can carry is illegal", () => {
    for (const bad of ["sk abc", "sk\nabc", "sk\tabc", "sk\u00e9", "sk\u0000"]) {
      assert.deepEqual(normalizeApiKey(bad), { ok: false, reason: "illegalCharacters" });
    }
  });

  test("a rejection names the defect, never the value", () => {
    // The value a caller must never see again is exactly the illegal one: a
    // well-formed key is returned by design, because the caller has to send it.
    const secret = "sk-very secret-with-a-newline\n";
    const text = JSON.stringify(normalizeApiKey(secret));
    assert.equal(text, JSON.stringify({ ok: false, reason: "illegalCharacters" }));
    assert.equal(text.includes("very"), false);
  });
});

describe("resolveSecret", () => {
  test("stored wins over the environment", () => {
    const hit = resolveSecret("K", { stored: { K: "from-file" }, env: { K: "from-env" } });
    assert.deepEqual(hit, { ref: "K", value: "from-file", source: "stored" });
  });

  test("an empty stored value is absent, so the environment answers", () => {
    const hit = resolveSecret("K", { stored: { K: "   " }, env: { K: "from-env" } });
    assert.equal(hit?.source, "env");
    assert.equal(hit?.value, "from-env");
  });

  test("a legacy value is the last layer", () => {
    assert.equal(resolveSecret("K", { legacy: "plain" })?.source, "legacy");
    assert.equal(resolveSecret("K", { stored: { K: "file" }, legacy: "plain" })?.value, "file");
    assert.equal(resolveSecret("K", { env: { K: "env" }, legacy: "plain" })?.value, "env");
  });

  test("nothing configured is undefined, not an empty hit", () => {
    assert.equal(resolveSecret("K", {}), undefined);
    assert.equal(resolveSecret("K", { stored: {}, env: {} }), undefined);
  });

  test("a name outside the grammar reads as not set instead of throwing", () => {
    assert.equal(resolveSecret("not-a-ref", { stored: { "not-a-ref": "x" } }), undefined);
  });

  test("the value is trimmed on the way out", () => {
    assert.equal(resolveSecret("K", { stored: { K: " sk-1 " } })?.value, "sk-1");
  });
});

describe("maskCredential", () => {
  test("keeps a prefix and suffix only when enough stays hidden", () => {
    const value = "sk-proj-abcdefghijklmnopqrstuvwxyz";
    const masked = maskCredential(value);
    assert.equal(masked.includes("•"), true);
    assert.equal(masked.includes("abcdefghijklmnopqrstuvwxyz"), false);
    assert.equal(masked.length, value.length);
  });

  test("masks a short value entirely", () => {
    assert.equal(maskCredential("sk-short"), "••••••••");
  });

  test("the mask never contains the whole value", () => {
    for (const value of ["sk-1234567890abcdef", "x", "a-b-c-d-e-f-g-h-i-j-k"]) {
      assert.notEqual(maskCredential(value), value);
    }
  });
});
