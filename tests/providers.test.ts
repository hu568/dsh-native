/**
 * The provider file, its precedence, and the one request client.ts builds from
 * it. Every case pins a file of its own, so nothing here reads the app's real
 * provider.json.
 */

import { describe, expect, test } from "nsh/test";
import fs from "fs/promises";
import { join } from "path";
import { chat } from "../src/client";
import type { Transport } from "../src/client";
import { applyEnv, config } from "../src/config";
import { appRoot } from "../src/paths";
import {
  activeProvider,
  loadProviders,
  parseProviders,
  providers,
  resolveProvider,
  setProvidersFile,
} from "../src/providers";
import type { Message } from "../src/model";
import { resetSecretsCache, setCredentialsPath, setRef } from "../src/secrets-file";

/** Where the tests' own provider files go. */
const DIR = join(appRoot(), ".nsh", "tmp-providers");

/** A file of this test's own; no text at all means no file (the missing case). */
async function pinned(text?: string): Promise<void> {
  await fs.mkdir(DIR, { recursive: true });
  const path = join(DIR, "provider.json");
  if (text === undefined) await fs.unlink(path).catch(() => {});
  else await fs.writeFile(path, text);
  setProvidersFile(path);
}

/** The app back to no provider file and no variables of its own. */
async function bare(): Promise<void> {
  setProvidersFile(null);
  setCredentialsPath(join(DIR, "absent-credentials.yaml"));
  resetSecretsCache();
  applyEnv({ DSH_BASE_URL: "", DSH_MODEL: "", DSH_API_KEY: "", DSH_PROVIDER: "" });
  await loadProviders();
  // This fixture runs beside the real provider.json in the app's directory, so a
  // case that forgets to pin one would read the example: drop the cache instead.
  setProvidersFile(join(DIR, "absent.json"));
  await loadProviders();
  setProvidersFile(null);
}

const SAMPLE = {
  active: "acme",
  providers: {
    acme: {
      baseUrl: "https://acme.example/v1",
      apiKey: "acme-key",
      authHeader: "x-api-key",
      headers: { "x-title": "dsh-native" },
      models: [{ id: "acme-large", name: "Acme Large" }, { id: "acme-small" }],
    },
    other: { baseUrl: "https://other.example/v1", apiKey: "other-key" },
  },
};

/** An empty well-formed stream: chat resolves with no content and no calls. */
function silence(): AsyncIterable<string> {
  return (async function* () {
    yield "data: [DONE]\n\n";
  })();
}

describe("parseProviders", () => {
  test("keeps the fields this app knows", () => {
    const file = parseProviders(JSON.stringify(SAMPLE));
    expect(file.active).toBe("acme");
    expect(Object.keys(file.providers ?? {}).sort()).toEqual(["acme", "other"]);
    expect(file.providers?.acme.baseUrl).toBe("https://acme.example/v1");
    expect(file.providers?.acme.authHeader).toBe("x-api-key");
    expect(file.providers?.acme.models?.map((model) => model.id)).toEqual(["acme-large", "acme-small"]);
  });

  test("broken JSON and a wrong shape are the empty file, not an error", () => {
    for (const text of ["{ not json", "[]", "\"text\"", "null", "{}"]) {
      const file = parseProviders(text);
      expect(file.active).toBe("");
      expect(file.providers).toEqual({});
    }
  });

  test("an active name no provider carries is no active provider", () => {
    const file = parseProviders(JSON.stringify({ active: "gone", providers: { acme: { baseUrl: "https://acme.example" } } }));
    expect(file.active).toBe("");
    expect(file.providers?.acme.baseUrl).toBe("https://acme.example");
  });

  test("a junk provider entry is dropped, not fatal", () => {
    const file = parseProviders(JSON.stringify({ providers: { good: { baseUrl: "https://good.example" }, bad: "nope", "  ": {} } }));
    expect(Object.keys(file.providers ?? {})).toEqual(["good"]);
  });
});

describe("loadProviders", () => {
  test("a missing file falls back to nothing, and never throws", async () => {
    await pinned();
    const file = await loadProviders();
    expect(file.active).toBe("");
    expect(file.providers).toEqual({});
    expect(activeProvider()).toBe("");
    expect(providers()).toEqual({});
    expect((await resolveProvider()).baseUrl).toBe("https://api.deepseek.com");
    await bare();
  });

  test("a broken file falls back to nothing too", async () => {
    await pinned("{ this is not json");
    await loadProviders();
    expect(activeProvider()).toBe("");
    await bare();
  });

  test("reads the file that is there, and the active one resolves", async () => {
    await pinned(JSON.stringify(SAMPLE));
    await loadProviders();
    expect(activeProvider()).toBe("acme");
    expect(Object.keys(providers()).sort()).toEqual(["acme", "other"]);
    const resolved = (await resolveProvider());
    expect(resolved.name).toBe("acme");
    expect(resolved.baseUrl).toBe("https://acme.example/v1");
    expect(resolved.authHeader).toBe("x-api-key");
    expect(resolved.headers["x-title"]).toBe("dsh-native");
    await bare();
  });

  test("a named provider resolves by name", async () => {
    await pinned(JSON.stringify(SAMPLE));
    await loadProviders();
    expect((await resolveProvider("other")).baseUrl).toBe("https://other.example/v1");
    await bare();
  });

  test("an unknown name, and the empty name, mean the environment alone", async () => {
    await pinned(JSON.stringify(SAMPLE));
    await loadProviders();
    expect((await resolveProvider("nope")).name).toBe("");
    expect((await resolveProvider("")).name).toBe("");
    expect((await resolveProvider("nope")).baseUrl).toBe("https://api.deepseek.com");
    await bare();
  });

  test("DSH_PROVIDER picks an entry without editing the file", async () => {
    await pinned(JSON.stringify(SAMPLE));
    await loadProviders();
    applyEnv({ DSH_PROVIDER: "other" });
    const chosen = await resolveProvider();
    expect(chosen.name).toBe("other");
    expect(chosen.baseUrl).toBe("https://other.example/v1");
    await bare();
  });

  test("an mtime change is a new file", async () => {
    await pinned(JSON.stringify({ active: "one", providers: { one: { baseUrl: "https://one.example" } } }));
    await loadProviders();
    expect(activeProvider()).toBe("one");
    await fs.writeFile(
      join(DIR, "provider.json"),
      JSON.stringify({ active: "two", providers: { two: { baseUrl: "https://two.example" } } }),
    );
    await loadProviders();
    expect(activeProvider()).toBe("two");
    expect((await resolveProvider()).baseUrl).toBe("https://two.example");
    await bare();
  });
});

describe("the precedence: environment, then provider.json, then the default", () => {
  test("the active provider's base URL and model win over the defaults", async () => {
    await pinned(JSON.stringify(SAMPLE));
    await loadProviders();
    const resolved = (await resolveProvider());
    expect(resolved.baseUrl).toBe("https://acme.example/v1");
    expect(resolved.model).toBe("acme-large");
    await bare();
  });

  test("an explicitly set base URL and model win over provider.json", async () => {
    await pinned(JSON.stringify(SAMPLE));
    await loadProviders();
    applyEnv({ DSH_BASE_URL: "https://env.example", DSH_MODEL: "env-model" });
    const resolved = (await resolveProvider());
    expect(resolved.baseUrl).toBe("https://env.example");
    expect(resolved.model).toBe("env-model");
    await bare();
  });

  test("one field can come from the environment and the other from the file", async () => {
    await pinned(JSON.stringify(SAMPLE));
    await loadProviders();
    applyEnv({ DSH_MODEL: "env-model" });
    const resolved = (await resolveProvider());
    expect(resolved.baseUrl).toBe("https://acme.example/v1");
    expect(resolved.model).toBe("env-model");
    await bare();
  });

  test("the environment's key wins over the provider's", async () => {
    await pinned(JSON.stringify(SAMPLE));
    await loadProviders();
    applyEnv({ DSH_API_KEY: "env-key" });
    expect((await resolveProvider()).apiKey).toBe("env-key");
    await bare();
    await pinned(JSON.stringify(SAMPLE));
    await loadProviders();
    expect((await resolveProvider()).apiKey).toBe("acme-key");
    await bare();
  });
});

describe("the request client.ts builds", () => {
  test("the provider's base URL, model and headers reach the transport", async () => {
    await pinned(JSON.stringify(SAMPLE));
    await loadProviders();
    const seen = { url: "", headers: {} as Record<string, string>, body: "" };
    const transport: Transport = {
      async stream(url, headers, body) {
        seen.url = url;
        seen.headers = headers;
        seen.body = body;
        return silence();
      },
    };
    const messages: Message[] = [{ role: "user", content: "hi" }];
    await chat(messages, [], () => {}, undefined, transport);
    expect(seen.url).toBe("https://acme.example/v1/chat/completions");
    expect(seen.headers["x-api-key"]).toBe("Bearer acme-key");
    expect(seen.headers["x-title"]).toBe("dsh-native");
    expect(seen.headers["authorization"]).toBe(undefined);
    expect(JSON.parse(seen.body).model).toBe("acme-large");
    await bare();
  });

  test("with no provider.json the endpoint is the environment's, as it always was", async () => {
    await pinned();
    await loadProviders();
    applyEnv({ DSH_BASE_URL: "https://api.deepseek.com/", DSH_MODEL: "deepseek-v4-pro", DSH_API_KEY: "k" });
    const seen = { url: "", headers: {} as Record<string, string>, body: "" };
    const transport: Transport = {
      async stream(url, headers, body) {
        seen.url = url;
        seen.headers = headers;
        seen.body = body;
        return silence();
      },
    };
    await chat([{ role: "user", content: "hi" }], [], () => {}, undefined, transport);
    expect(seen.url).toBe("https://api.deepseek.com/chat/completions");
    expect(seen.headers["authorization"]).toBe("Bearer k");
    expect(JSON.parse(seen.body).model).toBe("deepseek-v4-pro");
    await bare();
  });

  test("no key anywhere is one error, not a request", async () => {
    await pinned();
    await loadProviders();
    applyEnv({ DSH_API_KEY: "" });
    const transport: Transport = {
      async stream() {
        throw new Error("should not be called");
      },
    };
    await expect(chat([{ role: "user", content: "hi" }], [], () => {}, undefined, transport)).rejects.toThrow("no API key");
    await bare();
  });
});

describe("a key named by reference", () => {
  /** A provider file of this test's own, with one provider naming `ref`. */
  async function withRef(ref: string, extraFields: Record<string, unknown> = {}): Promise<void> {
    await pinned(
      JSON.stringify({
        active: "acme",
        providers: { acme: { baseUrl: "https://acme.example/v1", apiKeyEnv: ref, ...extraFields } },
      }),
    );
  }

  /** An in-memory request log, so a case can assert what the transport saw. */
  function recorder(): { transport: Transport; seen: { url: string; headers: Record<string, string>; body: string } } {
    const seen = { url: "", headers: {} as Record<string, string>, body: "" };
    return {
      seen,
      transport: {
        async stream(url, headers, body) {
          seen.url = url;
          seen.headers = headers;
          seen.body = body;
          return silence();
        },
      },
    };
  }

  test("reads the value from the credentials file", async () => {
    await withRef("DSH_TEST_PROVIDER_REF");
    await setCredentialsPath(join(DIR, "ref-credentials.yaml"));
    await fs.unlink(join(DIR, "ref-credentials.yaml")).catch(() => {});
    resetSecretsCache();
    await setRef("DSH_TEST_PROVIDER_REF", "sk-from-file");
    await loadProviders();
    const resolved = await resolveProvider();
    expect(resolved.apiKey).toBe("sk-from-file");
    expect(resolved.apiKeyRef).toBe("DSH_TEST_PROVIDER_REF");
    expect(resolved.apiKeySource).toBe("ref-stored");
    const { transport, seen } = recorder();
    await chat([{ role: "user", content: "hi" }], [], () => {}, undefined, transport);
    expect(seen.headers["authorization"]).toBe("Bearer sk-from-file");
    await bare();
  });

  test("falls back to the environment when the file has no value", async () => {
    setCredentialsPath(join(DIR, "absent-credentials.yaml"));
    resetSecretsCache();
    await withRef("DSH_TEST_ENV_REF");
    applyEnv({ DSH_TEST_ENV_REF: "sk-from-env" });
    await loadProviders();
    const resolved = await resolveProvider();
    expect(resolved.apiKey).toBe("sk-from-env");
    expect(resolved.apiKeySource).toBe("ref-env");
    await bare();
    applyEnv({ DSH_TEST_ENV_REF: "" });
  });

  test("a named reference that resolves nowhere fails loud, and never borrows another key", async () => {
    await withRef("DSH_TEST_MISSING_REF");
    // A key is available through the old chain; it must not be used.
    applyEnv({ DSH_API_KEY: "sk-somebody-elses" });
    await loadProviders();
    const failure = await resolveProvider().then(() => "", (err: Error) => err.message);
    expect(failure).toContain("DSH_TEST_MISSING_REF");
    expect(failure.includes("sk-somebody-elses")).toBe(false);
    // And no request is made.
    const transport: Transport = {
      async stream() {
        throw new Error("should not be called");
      },
    };
    await expect(chat([{ role: "user", content: "hi" }], [], () => {}, undefined, transport)).rejects.toThrow(
      "DSH_TEST_MISSING_REF",
    );
    await bare();
    applyEnv({ DSH_TEST_ENV_REF: "" });
  });

  test("a name outside the grammar says so instead of resolving", async () => {
    await withRef("not-a-name");
    await loadProviders();
    const failure = await resolveProvider().then(() => "", (err: Error) => err.message);
    expect(failure).toContain("POSIX");
    await bare();
  });

  test("an old plaintext apiKey still works when no reference is named", async () => {
    await pinned(JSON.stringify({ active: "acme", providers: { acme: { baseUrl: "https://acme.example", apiKey: "acme-key" } } }));
    await loadProviders();
    const resolved = await resolveProvider();
    expect(resolved.apiKey).toBe("acme-key");
    expect(resolved.apiKeySource).toBe("legacy");
    await bare();
  });

  test("the reference outranks a plaintext key in the same entry", async () => {
    setCredentialsPath(join(DIR, "ref-outranks.yaml"));
    await fs.unlink(join(DIR, "ref-outranks.yaml")).catch(() => {});
    resetSecretsCache();
    await setRef("DSH_TEST_OUTRANK", "sk-file-wins");
    await withRef("DSH_TEST_OUTRANK", { apiKey: "sk-plaintext-loses" });
    await loadProviders();
    const resolved = await resolveProvider();
    expect(resolved.apiKey).toBe("sk-file-wins");
    expect(resolved.apiKeySource).toBe("ref-stored");
    await bare();
  });
});

describe("a host that assigns config.apiKey itself", () => {
  test("outranks a provider's reference, as it outranks every other field", async () => {
    await pinned(
      JSON.stringify({
        active: "acme",
        providers: { acme: { baseUrl: "https://acme.example", apiKeyEnv: "DSH_TEST_HOST_REF" } },
      }),
    );
    setCredentialsPath(join(DIR, "absent-credentials.yaml"));
    resetSecretsCache();
    const before = config.apiKey;
    config.apiKey = "host-assigned";
    try {
      await loadProviders();
      const resolved = await resolveProvider();
      expect(resolved.apiKey).toBe("host-assigned");
      expect(resolved.apiKeySource).toBe("config");
    } finally {
      config.apiKey = before;
      await bare();
    }
  });

  test("without a host assignment the reference still wins over the env chain", async () => {
    setCredentialsPath(join(DIR, "host-override-credentials.yaml"));
    await fs.unlink(join(DIR, "host-override-credentials.yaml")).catch(() => {});
    resetSecretsCache();
    await setRef("DSH_TEST_HOST_REF2", "sk-from-file");
    await pinned(
      JSON.stringify({
        active: "acme",
        providers: { acme: { baseUrl: "https://acme.example", apiKeyEnv: "DSH_TEST_HOST_REF2" } },
      }),
    );
    applyEnv({ DSH_API_KEY: "sk-from-env" });
    await loadProviders();
    const resolved = await resolveProvider();
    expect(resolved.apiKey).toBe("sk-from-file");
    expect(resolved.apiKeySource).toBe("ref-stored");
    await bare();
  });
});
