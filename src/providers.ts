/**
 * Which OpenAI-compatible endpoint the app talks to.
 *
 * An optional `provider.json` in the app's directory lists endpoints and names
 * the active one:
 *
 * ```json
 * { "active": "deepseek", "providers": { "deepseek": { "baseUrl": "https://api.deepseek.com",
 *   "apiKey": "sk-...", "authHeader": "authorization", "headers": {},
 *   "models": [{ "id": "deepseek-flash", "name": "DeepSeek Flash" }] } } }
 * ```
 *
 * Precedence, one field at a time: a value the environment sets explicitly
 * (`DSH_BASE_URL` / `DSH_MODEL`, or a key, in `.env` or in the host's
 * environment), then the active provider's entry, then the built-in default.
 * A host that assigns `config` itself counts as explicit too.
 *
 * The key is the one field that may be a *reference* instead of a value:
 * `apiKeyEnv` names a POSIX variable, and `resolveProvider` resolves it per
 * request through the private credentials file, then the environment. That is
 * the `llm-pi-ai` rule this app keeps: a provider that names a credential must
 * resolve it or fail loud — it never silently falls back to another key that
 * happens to be in the environment. A plaintext `apiKey` still works and is the
 * last resort, so an old `provider.json` keeps running.
 *
 * Nothing here is written into `config`: the environment keeps the meaning it
 * already had, and `client.ts` asks here when it builds a request. The parsed
 * provider file is cached until its mtime moves; a key named by reference is
 * read from the credentials file per request, which is why `resolveProvider`
 * is asynchronous.
 *
 * A missing file, broken JSON, or a shape that is not a providers file is
 * `{ providers: {}, active: "" }` and never an error: an app without a
 * `provider.json` is the app this always was.
 *
 * Only OpenAI-compatible chat-completions endpoints are supported. Anthropic's
 * messages API and Google's generative-ai API speak different shapes and would
 * each be a `Transport` of their own, so they are explicitly out of scope.
 */

import fs from "fs/promises";
import { join } from "path";
import { config, mergedEnvironment, PREFIX, resolveConfig } from "./config";
import { appRoot, workdir } from "./paths";
import { isCredentialRefName, normalizeApiKey, resolveSecret } from "./secrets";
import { loadSecrets } from "./secrets-file";

/** One model a provider offers; `name` is for a picker, the wire uses `id`. */
export interface ProviderModel {
  id: string;
  name?: string;
}

/** One provider: where it is, how to authenticate, what it serves. */
export interface ProviderConfig {
  /** The OpenAI-compatible base URL, without `/chat/completions`. */
  baseUrl?: string;
  /** The name of the variable that carries the bearer token; the preferred form. */
  apiKeyEnv?: string;
  /**
   * A bearer token written out in this file. Kept for files that predate
   * `apiKeyEnv`, and the last resort below the reference and the environment.
   */
  apiKey?: string;
  /** Models a picker may offer; the first is the default when the environment names none. */
  models?: ProviderModel[];
  /** Extra request headers; the defaults are laid over them by `client.ts`. */
  headers?: Record<string, string>;
  /** The header the key goes in; `authorization` when absent. */
  authHeader?: string;
}

/** The file's shape. */
export interface ProvidersFile {
  /** The provider a request uses; "" (or absent) means the environment alone decides. */
  active?: string;
  providers?: Record<string, ProviderConfig>;
}

/** What one request needs, with the precedence above already applied. */
export interface ResolvedProvider {
  /** The provider's name in `provider.json`; "" when no provider is active. */
  name: string;
  baseUrl: string;
  model: string;
  apiKey: string;
  /** The provider's extra headers, header names lower-cased. */
  headers: Record<string, string>;
  /** The header the key goes in. */
  authHeader: string;
  /** The reference this request's key came from; "" when it came from a value. */
  apiKeyRef: string;
  /** Where the key came from; "" when the request has no key at all. */
  apiKeySource: "" | "ref-stored" | "ref-env" | "config" | "legacy";
  /** What the provider lists; empty when it lists nothing. */
  models: ProviderModel[];
}

/** An app with no providers file: the endpoint is whatever the environment says. */
const EMPTY: ProvidersFile = { providers: {}, active: "" };

/** The built-in defaults, for telling "set on purpose" from "never set". */
const DEFAULTS = resolveConfig(PREFIX, {});

/** The last file read, and the mtime it had; a moved mtime is a newer file. */
let cache: { path: string; mtimeMs: number; file: ProvidersFile } | null = null;

/** A path pinned by a test (or by a host that keeps its provider file elsewhere). */
let pinnedPath: string | null = null;

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A trimmed string, or "" for anything else. */
function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** The string-valued entries of `value`, with header names lower-cased (they are case-insensitive). */
function stringMap(value: unknown): Record<string, string> {
  const values: Record<string, string> = {};
  if (!isObject(value)) return values;
  for (const [name, raw] of Object.entries(value)) {
    if (typeof raw === "string") values[name.toLowerCase()] = raw;
  }
  return values;
}

/** The well-shaped entries of a `models` array; a junk entry is dropped, not an error. */
function modelList(value: unknown): ProviderModel[] {
  if (!Array.isArray(value)) return [];
  const models: ProviderModel[] = [];
  for (const raw of value) {
    if (!isObject(raw)) continue;
    const id = text(raw.id);
    if (id.length === 0) continue;
    const name = text(raw.name);
    models.push(name.length > 0 ? { id, name } : { id });
  }
  return models;
}

/** One `providers` entry, keeping only the fields this app knows; null when it is not an object. */
function providerConfig(value: unknown): ProviderConfig | null {
  if (!isObject(value)) return null;
  const entry: ProviderConfig = {};
  const baseUrl = text(value.baseUrl);
  if (baseUrl.length > 0) entry.baseUrl = baseUrl;
  // Kept even when it is not a POSIX name: `resolveProvider` reports that
  // distinctly from "named but not set", and parsing must never throw here.
  const apiKeyEnv = text(value.apiKeyEnv);
  if (apiKeyEnv.length > 0) entry.apiKeyEnv = apiKeyEnv;
  const apiKey = text(value.apiKey);
  if (apiKey.length > 0) entry.apiKey = apiKey;
  const headers = stringMap(value.headers);
  if (Object.keys(headers).length > 0) entry.headers = headers;
  const authHeader = text(value.authHeader);
  if (authHeader.length > 0) entry.authHeader = authHeader;
  const models = modelList(value.models);
  if (models.length > 0) entry.models = models;
  return entry;
}

/** A file's text as a providers file; anything unreadable is the empty file. */
export function parseProviders(source: string): ProvidersFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch {
    return EMPTY;
  }
  if (!isObject(parsed)) return EMPTY;
  const providers: Record<string, ProviderConfig> = {};
  if (isObject(parsed.providers)) {
    for (const [rawName, value] of Object.entries(parsed.providers)) {
      const name = rawName.trim();
      const entry = providerConfig(value);
      if (name.length === 0 || entry === null) continue;
      providers[name] = entry;
    }
  }
  // An active name no provider carries is no active provider, not a broken file.
  const wanted = text(parsed.active);
  const active = wanted.length > 0 && providers[wanted] !== undefined ? wanted : "";
  return { active, providers };
}

/** Pins the provider file; `null` goes back to the app's directory. For tests and hosts. */
export function setProvidersFile(path: string | null): void {
  const trimmed = path === null ? "" : path.trim();
  pinnedPath = trimmed.length > 0 ? trimmed : null;
  cache = null;
}

/** Where the file would be: the app's own directory first, then the working directory. */
async function locateFile(): Promise<string> {
  if (pinnedPath !== null) return pinnedPath;
  const candidates: string[] = [];
  for (const root of [appRoot(), workdir()]) {
    const dir = root.trim();
    if (dir.length === 0) continue;
    const path = join(dir, "provider.json");
    if (!candidates.includes(path)) candidates.push(path);
  }
  for (const path of candidates) {
    try {
      if (await fs.exists(path)) return path;
    } catch {
      // An unreadable directory is a candidate that is not there.
    }
  }
  return candidates.length > 0 ? candidates[0] : "";
}

/**
 * Reads `provider.json` as it is now: one stat per call, a parse only when the
 * mtime moved. No watcher, and nothing here ever throws.
 */
export async function loadProviders(): Promise<ProvidersFile> {
  const path = await locateFile();
  if (path.length === 0) {
    cache = null;
    return EMPTY;
  }
  try {
    const info = await fs.stat(path);
    if (cache !== null && cache.path === path && cache.mtimeMs === info.mtimeMs) return cache.file;
    const file = parseProviders(await fs.readFile(path, { encoding: "utf8" }));
    cache = { path, mtimeMs: info.mtimeMs, file };
    return file;
  } catch {
    // Missing or unreadable: a file with nothing in it, remembered as such.
    cache = { path, mtimeMs: -1, file: EMPTY };
    return EMPTY;
  }
}

/** Every provider the last read found; empty before the first `loadProviders`. */
export function providers(): Record<string, ProviderConfig> {
  return cache === null ? (EMPTY.providers as Record<string, ProviderConfig>) : cache.file.providers ?? {};
}

/** The active provider's name, or "" when the environment alone decides. */
export function activeProvider(): string {
  return cache === null ? "" : cache.file.active ?? "";
}

/** Whether the environment (or a host) set `name` on purpose rather than letting it default. */
function explicit(value: string, builtin: string): boolean {
  return value.length > 0 && value !== builtin;
}

/**
 * The key one provider entry answers with, and the layer it came from.
 *
 * A provider that names `apiKeyEnv` gets exactly one answer: the reference is
 * resolved or the request is refused. Handing back `undefined` here would let
 * the client fall through to whatever key the environment happens to carry,
 * billing one tenant for a request another meant to authenticate — the
 * `llm-pi-ai` rule, kept.
 */
async function keyOf(
  provider: string,
  entry: ProviderConfig | undefined,
): Promise<{ apiKey: string; apiKeyRef: string; apiKeySource: ResolvedProvider["apiKeySource"] }> {
  const ref = entry?.apiKeyEnv;
  // A key the host assigned to `config` is an override, exactly as it is for
  // every other field: a host embedding this kernel decides its own key, and
  // an entry naming a reference must not outrank it. Only when the host says
  // nothing does the provider's reference decide.
  const explicitKey = explicitKeyValue();
  if (explicitKey !== undefined) {
    return { apiKey: explicitKey, apiKeyRef: "", apiKeySource: "config" };
  }
  if (ref !== undefined) {
    if (!isCredentialRefName(ref)) {
      throw new Error(
        'provider "' + provider + '": apiKeyEnv ' + JSON.stringify(ref) +
          " is not a POSIX variable name, so nothing can resolve it",
      );
    }
    const document = await loadSecrets();
    const hit = resolveSecret(ref, { stored: document.refs, env: mergedEnvironment() });
    if (hit === undefined) {
      throw new Error(
        'no API key: provider "' + provider + '" names ' + ref +
          ", and neither " + (document.path.length > 0 ? document.path : "the credentials file") +
          " nor the environment sets it; store it with setRef, export it, or drop apiKeyEnv",
      );
    }
    // Trimmed silently; anything else cannot ride in an HTTP header, and the
    // reference is nameable here — inside fetch it would only be a 401.
    const checked = normalizeApiKey(hit.value);
    if (!checked.ok) {
      throw new Error(
        "the API key resolved from " + ref + " " +
          (checked.reason === "empty"
            ? "is blank; store the raw key or export it"
            : "contains characters no HTTP header can carry") +
          ' (provider "' + provider + '")',
      );
    }
    return {
      apiKey: checked.value,
      apiKeyRef: ref,
      apiKeySource: hit.source === "stored" ? "ref-stored" : "ref-env",
    };
  }
  // No reference named: the historical chain applies (environment, then a host
  // assignment — both land in `config.apiKey`), and only below it the plaintext
  // field, called out once, because it is the one thing a shareable
  // provider.json must not carry.
  const chain = config.apiKey.trim();
  if (chain.length > 0) return { apiKey: chain, apiKeyRef: "", apiKeySource: "config" };
  if (entry?.apiKey !== undefined && entry.apiKey.length > 0) {
    warnLegacyApiKey(provider);
    return { apiKey: entry.apiKey, apiKeyRef: "", apiKeySource: "legacy" };
  }
  return { apiKey: "", apiKeyRef: "", apiKeySource: "" };
}

/**
 * The key a host put in `config` on purpose, or undefined when the environment
 * is the only source.
 *
 * The three-level environment chain resolves into `config.apiKey` at load time,
 * so a non-empty value alone cannot tell "the host assigned this" from "a
 * variable was exported". Re-deriving the chain from the environment answers
 * exactly that: a value that differs from it was assigned by the host, and a
 * host assignment outranks a provider's reference the way it outranks every
 * other field.
 */
function explicitKeyValue(): string | undefined {
  const value = config.apiKey.trim();
  if (value.length === 0) return undefined;
  const env = mergedEnvironment();
  const chain =
    (env[PREFIX + "API_KEY"] ?? "").trim() ||
    (env["DEEPSEEK_API_KEY"] ?? "").trim() ||
    (env["API_KEY"] ?? "").trim();
  return value === chain ? undefined : value;
}

/** Providers whose plaintext `apiKey` was already reported; one line each, never the value. */
const legacyWarned = new Set<string>();

/** Reports a plaintext key in provider.json once per provider; the value is never printed. */
function warnLegacyApiKey(provider: string): void {
  if (legacyWarned.has(provider)) return;
  legacyWarned.add(provider);
  try {
    console.warn(
      'provider.json: provider "' + provider + '" carries a plaintext apiKey; move the value to the credentials file and use "apiKeyEnv" instead',
    );
  } catch {
    // A host without a console loses the notice, not the request.
  }
}

/** For tests: forgets which providers were already warned about. */
export function resetLegacyWarnings(): void {
  legacyWarned.clear();
}

/**
 * The endpoint a request uses: the named provider, the one `DSH_PROVIDER` names,
 * or the file's `active`. `undefined` means "whichever is active"; `""` means
 * "no provider, the environment alone", which is also what an unknown name
 * resolves to.
 *
 * Asynchronous because a key named by reference is read from the credentials
 * file on every call: that per-request read is what makes a rotated key reach
 * the next request without a restart. Call `loadProviders` first when the file
 * may have changed; `chat` does both.
 *
 * Throws when the provider names a reference that does not resolve, or one
 * whose value no HTTP header can carry. An app with neither a reference nor a
 * value resolves to an empty key and the client reports it, as before.
 */
export async function resolveProvider(name?: string): Promise<ResolvedProvider> {
  const file = cache === null ? EMPTY : cache.file;
  const chosen = config.provider.trim();
  const wanted = name === undefined ? (chosen.length > 0 ? chosen : file.active ?? "") : name.trim();
  const entry = wanted.length > 0 ? (file.providers ?? {})[wanted] : undefined;
  const listed = entry?.models?.[0]?.id ?? "";
  const baseUrl = explicit(config.baseUrl, DEFAULTS.baseUrl) ? config.baseUrl : entry?.baseUrl ?? config.baseUrl;
  const model = explicit(config.model, DEFAULTS.model) ? config.model : listed.length > 0 ? listed : config.model;
  const label = entry === undefined ? "" : wanted;
  const key = await keyOf(label.length > 0 ? label : "provider.json", entry);
  return {
    name: label,
    baseUrl,
    model,
    apiKey: key.apiKey,
    apiKeyRef: key.apiKeyRef,
    apiKeySource: key.apiKeySource,
    headers: { ...(entry?.headers ?? {}) },
    authHeader: entry?.authHeader ?? "authorization",
    models: [...(entry?.models ?? [])],
  };
}
