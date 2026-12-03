/**
 * Every knob of the agent, in one object. Nothing loads plugins: what the
 * composition is, is what `config` says it is.
 *
 * nsh's `process.env` is a fresh object of the granted names on every read, so
 * nothing may be written back into it: `.env` is merged here instead.
 */

import fs from "fs/promises";
import { join } from "path";
import process from "process";

export interface Config {
  /** The chat-completions endpoint and model. */
  baseUrl: string;
  model: string;
  /** The bearer token: `DEEPSEEK_API_KEY` (`.env` beside the app, then the process environment). */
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
  /** Where sessions are written; empty keeps them under the app's directory. */
  sessionDir: string;
}

/** The environment as the app sees it: what the host grants, then `.env`. */
const environment: Record<string, string> = {};

function hostEnv(): Record<string, string> {
  try {
    return process.env;
  } catch {
    return {};
  }
}

/** Reads `name` from `.env`, then the host, then `fallback`. */
function str(name: string, fallback: string): string {
  const fromFile = environment[name];
  if (fromFile !== undefined && fromFile.length > 0) return fromFile;
  const fromHost = hostEnv()[name];
  return fromHost === undefined || fromHost === "" ? fallback : fromHost;
}

function num(name: string, fallback: number): number {
  const raw = str(name, "");
  const value = raw.length === 0 ? NaN : Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

export const config: Config = {
  baseUrl: "https://api.deepseek.com",
  model: "deepseek-chat",
  apiKey: "",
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
  sessionDir: "",
};

/** Re-reads every field from the environment as it is now. */
export function refreshConfig(): void {
  config.baseUrl = str("DSH_BASE_URL", "https://api.deepseek.com");
  config.model = str("DSH_MODEL", "deepseek-chat");
  config.apiKey = str("DEEPSEEK_API_KEY", "");
  config.systemPrompt = str(
    "DSH_SYSTEM_PROMPT",
    "You are a helpful software engineer assistant. You edit files and run commands to solve the task.",
  );
  config.maxTokens = num("DSH_MAX_TOKENS", 8192);
  config.temperature = num("DSH_TEMPERATURE", 0.3);
  config.maxSteps = num("DSH_MAX_STEPS", 40);
  config.commandTimeoutMs = num("DSH_COMMAND_TIMEOUT_MS", 300_000);
  config.maxOutputLines = num("DSH_MAX_OUTPUT_LINES", 400);
  config.maxLineLength = num("DSH_MAX_LINE_LENGTH", 2000);
  config.readLimit = num("DSH_READ_LIMIT", 2000);
  config.historyLimit = num("DSH_HISTORY_LIMIT", 200);
  config.retryLimit = num("DSH_RETRY_LIMIT", 2);
  config.retryDelayMs = num("DSH_RETRY_DELAY_MS", 800);
  config.sessionDir = str("DSH_SESSION_DIR", "");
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
  if (await fs.exists(file)) {
    found = parseDotenv(await fs.readFile(file, { encoding: "utf8" }));
  }
  for (const [name, value] of Object.entries(found)) {
    if (environment[name] === undefined) environment[name] = value;
  }
  refreshConfig();
}

refreshConfig();
