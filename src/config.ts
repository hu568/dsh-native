/**
 * Every knob of the agent, in one object. Nothing loads plugins: what the
 * composition is, is what `config` says it is.
 *
 * Variable names carry a prefix so a host can own a namespace of its own:
 * `DSH_ENV_PREFIX` (read without any prefix) sets it, `DSH_` stays readable
 * underneath for a `.env` carried over from this repo, and `DEEPSEEK_API_KEY`
 * remains the last fallback for the key, because that is the name a host's
 * `.env` already has.
 *
 * One process has one prefix, fixed when the module loads: a prefix that moved
 * mid-run would leave half the knobs pointing at one namespace and half at
 * another. `resolveConfig` is the pure part, so a test can ask what a prefix
 * would do without changing this process's own.
 *
 * nsh's `process.env` is a fresh object of the granted names on every read, so
 * nothing may be written back into it: `.env` is merged here instead.
 *
 * The key is the one field that is a *reference* rather than a value: `apiKey`
 * still reads the three-level env chain, but the value it finds is normally a
 * name (`DEEPSEEK_API_KEY`) that `secrets.ts` resolves against the private
 * credentials file first. See `docs/configuration.md`.
 */

import fs from "fs/promises";
import { join } from "path";
import process from "process";

export interface Config {
  /** The chat-completions endpoint and model. */
  baseUrl: string;
  model: string;
  /** Which provider `provider.json` entry a request uses; "" follows its `active`. */
  provider: string;
  /**
   * The key a request falls back to when its provider names no reference: the
   * prefixed `API_KEY`, then `DEEPSEEK_API_KEY`, then `API_KEY`. Empty until
   * `loadEnvFile` / a host assignment says otherwise; the private credentials
   * file is read per request by `secrets-file.ts`, not into this field.
   */
  apiKey: string;
  /** The persona, before the environment section. */
  systemPrompt: string;
  /** Requests stop at this many completion tokens. */
  maxTokens: number;
  /** Sampling temperature. */
  temperature: number;
  /** How many model requests one turn may take before the loop gives up. */
  maxSteps: number;
  /** Shell commands stop after this many milliseconds. */
  commandTimeoutMs: number;
  /** Tool output kept in context: lines, and characters per line. */
  maxOutputLines: number;
  maxLineLength: number;
  /** A file read returns at most this many lines. */
  readLimit: number;
  /** The loop keeps at most this many messages of history. */
  historyLimit: number;
  /** Request-level retries after a 429, a 5xx or a broken connection. */
  retryLimit: number;
  /** The first retry waits this long; each further one doubles it. */
  retryDelayMs: number;
  /** The web search endpoint and its key; both empty until a host sets them. */
  webSearchUrl: string;
  webSearchKey: string;
  /** Where sessions are written; empty follows the host's data root. */
  sessionDir: string;
  /** The directory the tools work in; empty follows the host's data root. */
  workdir: string;
}

const DEFAULTS = {
  baseUrl: "https://api.deepseek.com",
  model: "deepseek-flash",
  systemPrompt: "You are a helpful software engineer assistant. You edit files and run commands to solve the task.",
  maxTokens: 8192,
  temperature: 0.3,
  maxSteps: 40,
  commandTimeoutMs: 300_000,
  maxOutputLines: 400,
  maxLineLength: 2000,
  readLimit: 2000,
  historyLimit: 200,
  retryLimit: 2,
  retryDelayMs: 800,
  webSearchUrl: "",
  webSearchKey: "",
};

/** The environment as the app sees it: what the host grants, then `.env`. */
const environment: Record<string, string> = {};

function hostEnv(): Record<string, string> {
  try {
    return process.env;
  } catch {
    return {};
  }
}

/** What the host grants, with `.env` laid over it; an empty `.env` value does not hide the host's. */
export function mergedEnvironment(): Record<string, string> {
  const merged: Record<string, string> = { ...hostEnv() };
  for (const [name, value] of Object.entries(environment)) {
    if (value.length > 0) merged[name] = value;
  }
  return merged;
}

/** The prefix a set of variables asks for: `DSH_ENV_PREFIX`, read without a prefix. */
export function envPrefix(env: Record<string, string>): string {
  const value = raw(env, "DSH_ENV_PREFIX").trim();
  return value.length === 0 ? "DSH_" : value;
}

/** The prefix of this process, fixed when the module loads. */
export const PREFIX = envPrefix(mergedEnvironment());

/** A variable exactly as named, or "" when it is missing or empty. */
function raw(env: Record<string, string>, name: string): string {
  const value = env[name];
  return value === undefined ? "" : value;
}

/**
 * Reads `prefix + name`, then `DSH_ + name` (`prefix` is already that in the
 * default case), then `fallback`.
 */
function str(prefix: string, env: Record<string, string>, name: string, fallback: string): string {
  const keys = prefix === "DSH_" ? ["DSH_" + name] : [prefix + name, "DSH_" + name];
  for (const key of keys) {
    const value = raw(env, key);
    if (value.length > 0) return value;
  }
  return fallback;
}

/** A number under the prefix, or `fallback` when it is missing or not one. */
function num(prefix: string, env: Record<string, string>, name: string, fallback: number): number {
  const raw = str(prefix, env, name, "");
  const value = raw.length === 0 ? NaN : Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

/** Every knob as one set of variables reads it; pure, so a test can try a prefix. */
export function resolveConfig(prefix: string, env: Record<string, string>): Config {
  return {
    baseUrl: str(prefix, env, "BASE_URL", DEFAULTS.baseUrl),
    model: str(prefix, env, "MODEL", DEFAULTS.model),
    // Explicitly chosen provider, so a host or a .env can switch endpoints
    // without editing the shareable provider.json.
    provider: str(prefix, env, "PROVIDER", ""),
    // Fixed three-level chain: the prefixed name, then the name a host's `.env`
    // already uses, then the bare one. `DSH_API_KEY` is not a step of its own, so
    // a host's prefix never reads a key meant for another one.
    apiKey: raw(env, prefix + "API_KEY") || raw(env, "DEEPSEEK_API_KEY") || raw(env, "API_KEY"),
    systemPrompt: str(prefix, env, "SYSTEM_PROMPT", DEFAULTS.systemPrompt),
    maxTokens: num(prefix, env, "MAX_TOKENS", DEFAULTS.maxTokens),
    temperature: num(prefix, env, "TEMPERATURE", DEFAULTS.temperature),
    maxSteps: num(prefix, env, "MAX_STEPS", DEFAULTS.maxSteps),
    commandTimeoutMs: num(prefix, env, "COMMAND_TIMEOUT_MS", DEFAULTS.commandTimeoutMs),
    maxOutputLines: num(prefix, env, "MAX_OUTPUT_LINES", DEFAULTS.maxOutputLines),
    maxLineLength: num(prefix, env, "MAX_LINE_LENGTH", DEFAULTS.maxLineLength),
    readLimit: num(prefix, env, "READ_LIMIT", DEFAULTS.readLimit),
    historyLimit: num(prefix, env, "HISTORY_LIMIT", DEFAULTS.historyLimit),
    retryLimit: num(prefix, env, "RETRY_LIMIT", DEFAULTS.retryLimit),
    retryDelayMs: num(prefix, env, "RETRY_DELAY_MS", DEFAULTS.retryDelayMs),
    // Deliberately without a default: the tool reports a missing endpoint or key
    // as one Error result, it never guesses a service.
    webSearchUrl: str(prefix, env, "WEB_SEARCH_URL", DEFAULTS.webSearchUrl),
    webSearchKey: str(prefix, env, "WEB_SEARCH_KEY", DEFAULTS.webSearchKey),
    sessionDir: str(prefix, env, "SESSION_DIR", ""),
    workdir: str(prefix, env, "WORKDIR", ""),
  };
}

export const config: Config = resolveConfig(PREFIX, mergedEnvironment());

/** Re-reads every field from the environment as it is now. */
export function refreshConfig(): void {
  Object.assign(config, resolveConfig(PREFIX, mergedEnvironment()));
}

/** `KEY = value` pairs of a dotenv text: quotes stripped, comments dropped. */
export function parseDotenv(text: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) continue;
    const match = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(trimmed);
    if (match === null) continue;
    values[match[1]] = match[2].replace(/^["']|["']$/g, "");
  }
  return values;
}

/** Takes `.env` from `dir` (when it is there) and refreshes `config`. Missing file is fine. */
export async function loadEnvFile(dir: string): Promise<void> {
  const file = join(dir, ".env");
  let found: Record<string, string> = {};
  try {
    if (await fs.exists(file)) {
      found = parseDotenv(await fs.readFile(file, { encoding: "utf8" }));
    }
  } catch {
    found = {};
  }
  for (const [name, value] of Object.entries(found)) {
    if (environment[name] === undefined) environment[name] = value;
  }
  refreshConfig();
}

/** For tests: hands the app a set of variables, as if a `.env` had been read. */
export function applyEnv(values: Record<string, string>): void {
  for (const [name, value] of Object.entries(values)) environment[name] = value;
  refreshConfig();
}
