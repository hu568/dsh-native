import { describe, expect, test } from "nsh/test";
import { applyEnv, config, envPrefix, PREFIX, resolveConfig } from "../src/config";

describe("variables without a prefix of their own", () => {
  test("the default prefix is DSH_", () => {
    expect(envPrefix({})).toBe("DSH_");
    expect(envPrefix({ DSH_ENV_PREFIX: "  " })).toBe("DSH_");
    expect(envPrefix({ DSH_ENV_PREFIX: "PRETCO_" })).toBe("PRETCO_");
  });

  test("this process's prefix is read once, from the environment", () => {
    expect(PREFIX.length).toBeGreaterThan(0);
    expect(PREFIX.endsWith("_")).toBe(true);
  });
});

describe("resolveConfig with a prefix", () => {
  test("the prefixed name wins", () => {
    const resolved = resolveConfig("PRETCO_", { PRETCO_MODEL: "pretco-model", DSH_MODEL: "dsh-model" });
    expect(resolved.model).toBe("pretco-model");
  });

  test("DSH_ still works underneath, for a .env carried over from this repo", () => {
    expect(resolveConfig("PRETCO_", { DSH_MODEL: "dsh-model" }).model).toBe("dsh-model");
    expect(resolveConfig("PRETCO_", { DSH_MAX_STEPS: "7" }).maxSteps).toBe(7);
  });

  test("an unprefixed name is not a knob", () => {
    expect(resolveConfig("PRETCO_", { MODEL: "bare" }).model).toBe("deepseek-flash");
  });

  test("the default prefix reads DSH_ only", () => {
    expect(resolveConfig("DSH_", { DSH_TEMPERATURE: "0.9" }).temperature).toBe(0.9);
    expect(resolveConfig("DSH_", { TEMPERATURE: "0.9" }).temperature).toBe(0.3);
  });

  test("the provider knob follows the prefix like any other", () => {
    expect(resolveConfig("PRETCO_", { PRETCO_PROVIDER: "acme" }).provider).toBe("acme");
    expect(resolveConfig("DSH_", { DSH_PROVIDER: "acme" }).provider).toBe("acme");
    expect(resolveConfig("PRETCO_", { DSH_PROVIDER: "dsh" }).provider).toBe("dsh");
    expect(resolveConfig("PRETCO_", {}).provider).toBe("");
  });

  test("a value that is not a number keeps the default", () => {
    expect(resolveConfig("DSH_", { DSH_MAX_STEPS: "nope" }).maxSteps).toBe(40);
    expect(resolveConfig("DSH_", { DSH_MAX_STEPS: "0" }).maxSteps).toBe(0);
  });
});

describe("the API key chain", () => {
  test("prefixed key first", () => {
    const env = { PRETCO_API_KEY: "pretco-key", DEEPSEEK_API_KEY: "deepseek-key", API_KEY: "bare-key" };
    expect(resolveConfig("PRETCO_", env).apiKey).toBe("pretco-key");
  });

  test("DEEPSEEK_API_KEY is the fallback", () => {
    const env = { DEEPSEEK_API_KEY: "deepseek-key", API_KEY: "bare-key" };
    expect(resolveConfig("PRETCO_", env).apiKey).toBe("deepseek-key");
    expect(resolveConfig("DSH_", env).apiKey).toBe("deepseek-key");
  });

  test("the bare name is the last fallback", () => {
    expect(resolveConfig("PRETCO_", { API_KEY: "bare-key" }).apiKey).toBe("bare-key");
    expect(resolveConfig("PRETCO_", {}).apiKey).toBe("");
  });
});

describe("the API key chain is exactly three levels", () => {
  test("with a prefix, DSH_API_KEY is not a step of its own", () => {
    const env = { DSH_API_KEY: "dsh-key", DEEPSEEK_API_KEY: "deepseek-key" };
    expect(resolveConfig("PRETCO_", env).apiKey).toBe("deepseek-key");
  });

  test("the default prefix reads DSH_API_KEY", () => {
    expect(resolveConfig("DSH_", { DSH_API_KEY: "dsh-key" }).apiKey).toBe("dsh-key");
  });
});

describe("applyEnv", () => {
  test("refreshes the live config", () => {
    applyEnv({ DSH_MODEL: "live-model", DSH_MAX_STEPS: "3", DSH_SESSION_DIR: "/sessions" });
    expect(config.model).toBe("live-model");
    expect(config.maxSteps).toBe(3);
    expect(config.sessionDir).toBe("/sessions");
    applyEnv({ DSH_MODEL: "", DSH_MAX_STEPS: "", DSH_SESSION_DIR: "" });
    expect(config.model).toBe("deepseek-flash");
    expect(config.maxSteps).toBe(40);
    expect(config.sessionDir).toBe("");
  });
});