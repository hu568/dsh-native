/**
 * The private credentials file: where a value actually lives.
 *
 * Taken from deepseek-harness/packages/credentials-local, cut down to a
 * zero-dependency YAML subset and to the one thing this app stores — API keys.
 * The document looks like this:
 *
 *     version: 1
 *     refs:
 *       DEEPSEEK_API_KEY: sk-...
 *     records: {}
 *
 * What survives from upstream is the contract, not the machinery:
 *
 * - One versioned document, owner-private. refs maps a reference to its value;
 *   records is reserved for dsh's grant/OAuth layout and is kept byte for byte,
 *   never interpreted, so a file shared with dsh survives a write from here.
 * - A stored value outranks the environment. Rotation only touches this file;
 *   the next request reads it, no restart.
 * - Only the target line changes. setRef / unsetRef patch one line and leave
 *   comments, other refs, and the records block exactly as they were.
 * - A broken document is loud. A parse failure names the path and line, and
 *   never silently falls back to the environment: a file that exists but
 *   cannot be understood must not read as "no credentials stored".
 * - Writes are atomic. Temp file in the same directory, then rename.
 *
 * What is dropped, and why:
 *
 * - chmod 0600. NSH's fs grants readFile/writeFile/stat and nothing else —
 *   there is no chmod, and no mode argument on writeFile. The file inherits the
 *   process umask (0644 by default), so this module can only *report* that
 *   mode, via loosePermissions, instead of refusing to load. Reporting is
 *   honest; refusing would brick every NSH user.
 * - watcher, cross-process lock. One process, one stat per request.
 * - comment-preserving YAML tree. Parsing a real YAML document needs a
 *   library; the subset above is parsed by hand and a line patch is what keeps
 *   comments intact.
 */

import fs from "fs/promises";
import { dirname, join } from "path";
import process from "process";
import { mergedEnvironment } from "./config";
import { appRoot, dataDirectory } from "./paths";
import { credentialRef, maskCredential, normalizeApiKey, resolveSecret } from "./secrets";
import type { CredentialRef, RefDescription, SecretHit } from "./secrets";

/** The file's basename, in the host's data root. */
const FILENAME = ".credentials.yaml";

/** The layout this build reads and writes. */
export const DOCUMENT_VERSION = 1;

/** One parsed credentials document. */
export interface SecretsDocument {
  version: number;
  /** Reference-to-value, as stored; empty when the file is absent. */
  refs: Record<string, string>;
  /** The records section as it was written, opaque to this build. */
  recordsText: string;
  /** The file this came from; "" when the app has no writable location. */
  path: string;
  /** Whether the file is there right now. */
  exists: boolean;
  /** Things worth saying out loud, never containing a value. */
  warnings: string[];
}

/** The empty document: no file, no values. */
function emptyDocument(path: string, exists = false): SecretsDocument {
  return { version: DOCUMENT_VERSION, refs: {}, recordsText: "", path, exists, warnings: [] };
}

/** A path pinned by a test or a host that keeps the file elsewhere. */
let pinnedPath: string | null = null;

/** Pins the credentials file; null goes back to the data root. */
export function setCredentialsPath(path: string | null): void {
  const trimmed = path === null ? "" : path.trim();
  pinnedPath = trimmed.length > 0 ? trimmed : null;
  cache = null;
}

/**
 * Where the file lives: an explicitly pinned path, then DSH_CREDENTIALS_FILE,
 * then <host data root>/.credentials.yaml, then <app>/.credentials.yaml — the
 * same fallback the session directory uses. "" only when even the app
 * directory is unknown (a synthetic bundle root).
 */
export function credentialsPath(): string {
  if (pinnedPath !== null) return pinnedPath;
  // Read through the merged environment so a .env can move the file too, the
  // same way every other path knob works.
  const configured = (mergedEnvironment()["DSH_CREDENTIALS_FILE"] ?? "").trim();
  if (configured.length > 0) return configured;
  const data = dataDirectory();
  if (data.length > 0) return join(data, FILENAME);
  const app = appRoot();
  return app.length > 0 ? join(app, FILENAME) : "";
}

/** Permission bits outside the owner; a credentials file should have none. */
const GROUP_OTHER_BITS = 0o077;

/** A refusal whose text names the file and the line, and never repeats a value. */
function fail(path: string, line: number, what: string): never {
  const where = line > 0 ? path + ":" + line : path;
  throw new Error("credentials: " + where + ": " + what);
}

/** Whether a plain scalar starts with something this subset refuses to guess at. */
const UNSUPPORTED_SCALAR = /^[|>{}\[\]&*!]/;

/**
 * Reads one scalar: double-quoted with JSON escapes, single-quoted with the
 * doubled-quote escape, or a plain scalar up to a comment. Returns the value;
 * an empty plain scalar is "" and the caller decides whether that is legal.
 */
function scalar(raw: string, path: string, line: number): string {
  const text = raw.trim();
  if (text.length === 0) return "";
  if (text.startsWith('"')) {
    let escaped = false;
    for (let index = 1; index < text.length; index += 1) {
      const char = text[index];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (char === "\\") {
        escaped = true;
        continue;
      }
      if (char !== '"') continue;
      const rest = text.slice(index + 1).trim();
      if (rest.length > 0 && !rest.startsWith("#")) fail(path, line, "text after a quoted value");
      const body = text.slice(1, index);
      try {
        return JSON.parse('"' + body + '"') as string;
      } catch {
        return fail(path, line, "a quoted value with an invalid escape");
      }
    }
    return fail(path, line, "a quoted value that never closes");
  }
  if (text.startsWith("'")) {
    let value = "";
    for (let index = 1; index < text.length; index += 1) {
      const char = text[index];
      if (char !== "'") {
        value += char;
        continue;
      }
      if (text[index + 1] === "'") {
        value += "'";
        index += 1;
        continue;
      }
      const rest = text.slice(index + 1).trim();
      if (rest.length > 0 && !rest.startsWith("#")) fail(path, line, "text after a quoted value");
      return value;
    }
    return fail(path, line, "a quoted value that never closes");
  }
  if (UNSUPPORTED_SCALAR.test(text)) {
    return fail(path, line, "a YAML feature this build does not read (only plain and quoted scalars)");
  }
  const comment = text.search(/\s#/);
  return (comment < 0 ? text : text.slice(0, comment)).trim();
}

/** A top-level line: key:, or key: value. */
const TOP_LEVEL = /^([A-Za-z_][A-Za-z0-9_-]*)\s*:(.*)$/;

/** An indented mapping entry inside refs. */
const ENTRY = /^\s{1,}[^\s#][^:]*\s*:(.*)$/;

/**
 * Parses the document. Everything inside refs is admitted or rejected — an
 * unaddressable name, an empty value, a repeated key — because a silently
 * ignored entry reads as "the key I stored has no effect". An unknown
 * top-level key is a warning instead: a foreign block another tool wrote must
 * not stop the app from booting, and a write leaves its lines untouched.
 */
export function parseSecrets(text: string, path: string): SecretsDocument {
  const document = emptyDocument(path, true);
  const lines = text.replace(/^\uFEFF/, "").split("\n");
  let version: number | undefined;
  let section: "refs" | "records" | "unknown" = "unknown";
  const records: string[] = [];
  const seen = new Map<string, number>();
  let sawContent = false;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].replace(/\r$/, "");
    const trimmed = line.trim();
    const at = index + 1;
    if (/^\s*\t/.test(line)) fail(path, at, "a tab is not indentation in this file; use two spaces");
    if (trimmed.length === 0 || trimmed.startsWith("#")) {
      if (section === "records") records.push(line);
      continue;
    }
    const indented = /^\s/.test(line);
    if (!indented) {
      const match = TOP_LEVEL.exec(line);
      if (match === null) fail(path, at, "expected a key and a colon at the start of a line");
      const name = match[1];
      const rest = match[2].trim();
      sawContent = true;
      if (name === "version") {
        const value = scalar(rest, path, at);
        const parsed = Number(value);
        if (!Number.isInteger(parsed)) fail(path, at, "version must be an integer");
        version = parsed;
        section = "unknown";
        continue;
      }
      if (name === "refs") {
        section = "refs";
        // An inline empty mapping is "nothing stored yet"; the next write
        // expands it into a block.
        if (rest.length > 0 && rest !== "{}" && rest !== "~" && rest !== "null") {
          fail(path, at, "refs must be a mapping with one NAME: value per line");
        }
        continue;
      }
      if (name === "records") {
        section = "records";
        if (rest.length > 0 && rest !== "{}" && rest !== "~" && rest !== "null") {
          fail(path, at, "records must be a mapping or an empty pair of braces");
        }
        continue;
      }
      document.warnings.push("unknown top-level key " + JSON.stringify(name) + " (kept, resolves nothing)");
      section = "unknown";
      continue;
    }
    // Indented, then: an entry of the section above it.
    if (section === "unknown") continue;
    if (section === "records") {
      records.push(line);
      continue;
    }
    const entry = ENTRY.exec(line);
    if (entry === null) fail(path, at, "expected an indented NAME: value line inside refs");
    const trimmedLine = line.trim();
    const name = trimmedLine.slice(0, trimmedLine.indexOf(":")).trim();
    try {
      credentialRef(name);
    } catch {
      return fail(path, at, "a reference name must be a POSIX identifier such as DEEPSEEK_API_KEY");
    }
    if (seen.has(name)) fail(path, at, "duplicate reference " + JSON.stringify(name));
    seen.set(name, at);
    const value = scalar(entry[1], path, at);
    if (value.length === 0) {
      fail(path, at, "the value for " + JSON.stringify(name) + " is empty; remove the line instead");
    }
    document.refs[name] = value;
  }
  if (sawContent && version === undefined) {
    fail(path, 1, "no version line; this build reads version " + String(DOCUMENT_VERSION));
  }
  if (version !== undefined && version !== DOCUMENT_VERSION) {
    fail(path, 1, "version " + JSON.stringify(version) + "; this build reads version " + String(DOCUMENT_VERSION));
  }
  document.version = version ?? DOCUMENT_VERSION;
  document.recordsText = records.length === 0 ? "" : records.join("\n") + "\n";
  return document;
}

/** The last document read, and the stat that produced it. */
let cache: { path: string; mtimeMs: number; size: number; document: SecretsDocument } | null = null;

/** The document as of the last successful load; empty before the first one. */
export function secretsSnapshot(): SecretsDocument {
  return cache === null ? emptyDocument(credentialsPath()) : cache.document;
}

/** Forgets the cache, so the next load reads the file; for tests and hosts. */
export function resetSecretsCache(): void {
  cache = null;
  permissionReported.clear();
}

/** A stat that answers absence instead of throwing. */
async function statOf(path: string): Promise<{ mtimeMs: number; size: number; mode: number } | null> {
  try {
    const info = await fs.stat(path);
    return { mtimeMs: info.mtimeMs, size: info.size, mode: info.mode };
  } catch {
    return null;
  }
}

/** Whether the file's mode lets someone other than its owner read it. */
function loosePermissions(mode: number): boolean {
  return (mode & GROUP_OTHER_BITS) !== 0;
}

/**
 * Paths whose mode was already reported. NSH cannot chmod, so every load of a
 * file the umask created would carry the same advice; saying it once per file
 * is the difference between a notice and noise.
 */
const permissionReported = new Set<string>();

/**
 * Reads the file as it is now: one stat per call, a parse only when the mtime
 * or the size moved. An absent file is an empty store; an unreadable or
 * invalid one throws, so a request fails with the path instead of quietly
 * authenticating as somebody else.
 */
export async function loadSecrets(): Promise<SecretsDocument> {
  const path = credentialsPath();
  if (path.length === 0) {
    cache = { path, mtimeMs: -1, size: -1, document: emptyDocument(path) };
    return cache.document;
  }
  const info = await statOf(path);
  if (info === null) {
    cache = { path, mtimeMs: -1, size: -1, document: emptyDocument(path) };
    return cache.document;
  }
  if (cache !== null && cache.path === path && cache.mtimeMs === info.mtimeMs && cache.size === info.size) {
    return cache.document;
  }
  let text: string;
  try {
    text = await fs.readFile(path, "utf8");
  } catch {
    // Stat said it is there and the read failed: that is not "no credentials",
    // it is a file this process cannot use, and the request must say so.
    throw new Error("credentials: cannot read " + path);
  }
  const document = parseSecrets(text, path);
  // NSH grants no chmod, so this is a report, not a refusal, and only once.
  const modeKey = path + ":" + String(info.mode & 0o777);
  if (process.platform !== "win32" && loosePermissions(info.mode) && !permissionReported.has(modeKey)) {
    permissionReported.add(modeKey);
    document.warnings.push(
      "the file is readable beyond its owner (mode " +
        (info.mode & 0o777).toString(8) +
        "); run chmod 600 " +
        path +
        " — this build cannot set the mode itself",
    );
  }
  cache = { path, mtimeMs: info.mtimeMs, size: info.size, document };
  return document;
}

/** The index of a top-level key's line, or -1. */
function findTopLevel(lines: string[], key: string): number {
  for (let index = 0; index < lines.length; index += 1) {
    const match = TOP_LEVEL.exec(lines[index]);
    if (match !== null && match[1] === key) return index;
  }
  return -1;
}

/** Where a top-level section ends: the next unindented, non-blank, non-comment line. */
function sectionEnd(lines: string[], start: number): number {
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.trim().length === 0 || line.trim().startsWith("#")) continue;
    if (!/^\s/.test(line)) return index;
  }
  return lines.length;
}

/** The reference a line inside refs carries. */
function entryName(line: string): string {
  const trimmed = line.trim();
  const at = trimmed.indexOf(":");
  return at <= 0 ? "" : trimmed.slice(0, at).trim();
}

/**
 * Renders the document with one reference set (value given) or removed.
 * Only the line that carries the reference changes: comments, the order of the
 * other references, and the entire records block are copied through.
 */
export function renderRef(text: string, ref: CredentialRef, value: string | undefined): string {
  const hadTrailingNewline = text.length === 0 || text.endsWith("\n");
  const lines = text.length === 0 ? [] : text.replace(/^\uFEFF/, "").replace(/\n$/, "").split("\n");
  const encoded = JSON.stringify(value ?? "");
  let refsAt = findTopLevel(lines, "refs");
  if (refsAt < 0) {
    // No refs section: stamp the version if it is missing, then open one.
    if (findTopLevel(lines, "version") < 0) lines.unshift("version: " + String(DOCUMENT_VERSION));
    const versionAt = findTopLevel(lines, "version");
    refsAt = versionAt + 1;
    lines.splice(refsAt, 0, "refs:");
  } else {
    // An inline empty mapping on one line becomes a real block first.
    const inline = TOP_LEVEL.exec(lines[refsAt]);
    const rest = inline === null ? "" : inline[2].trim();
    if (rest.length > 0) lines.splice(refsAt, 1, "refs:");
  }
  const end = sectionEnd(lines, refsAt);
  let target = -1;
  for (let index = refsAt + 1; index < end; index += 1) {
    if (entryName(lines[index]) === ref) {
      target = index;
      break;
    }
  }
  if (value === undefined) {
    if (target >= 0) lines.splice(target, 1);
  } else if (target >= 0) {
    lines[target] = "  " + ref + ": " + encoded;
  } else {
    lines.splice(end, 0, "  " + ref + ": " + encoded);
  }
  const out = lines.join("\n");
  return hadTrailingNewline || lines.length === 0 ? out + "\n" : out;
}

/** Writes text atomically: a sibling temp file, then a rename over the target. */
async function writeAtomic(path: string, text: string): Promise<void> {
  const dir = dirname(path);
  await fs.mkdir(dir, { recursive: true });
  const tmp = join(dir, ".tmp-" + FILENAME + "-" + String(Date.now()) + "-" + String(Math.random()).slice(2, 10));
  await fs.writeFile(tmp, text);
  try {
    await fs.rename(tmp, path);
  } catch (first) {
    // A platform whose rename refuses to replace a file: drop the old one first.
    try {
      await fs.unlink(path);
      await fs.rename(tmp, path);
    } catch {
      await fs.unlink(tmp).catch(() => {});
      throw first;
    }
  }
}

/** Reads the current text, or "" when there is no file yet. */
async function currentText(path: string): Promise<string> {
  try {
    return await fs.readFile(path, "utf8");
  } catch {
    return "";
  }
}

/**
 * Stores one reference. The value is normalized first: empty and
 * header-hostile values are refused here, where the reference can be named,
 * rather than inside fetch.
 */
export async function setRef(ref: string, value: string): Promise<void> {
  const name = credentialRef(ref.trim());
  const checked = normalizeApiKey(value);
  if (!checked.ok) {
    throw new Error(
      checked.reason === "empty"
        ? "credentials: an empty value cannot be stored for " + name + "; use unsetRef"
        : "credentials: the value for " + name + " is not a printable ASCII token, so no HTTP header can carry it",
    );
  }
  const path = credentialsPath();
  if (path.length === 0) throw new Error("credentials: this app has no writable location for " + FILENAME);
  const text = await currentText(path);
  // A document this build cannot parse must not be overwritten.
  if (text.length > 0) parseSecrets(text, path);
  await writeAtomic(path, renderRef(text, name, checked.value));
  cache = null;
}

/** Removes one reference; removing an absent one is a no-op. */
export async function unsetRef(ref: string): Promise<void> {
  const name = credentialRef(ref.trim());
  const path = credentialsPath();
  if (path.length === 0) return;
  const text = await currentText(path);
  if (text.length === 0) return;
  const document = parseSecrets(text, path);
  if (!Object.prototype.hasOwnProperty.call(document.refs, name)) return;
  await writeAtomic(path, renderRef(text, name, undefined));
  cache = null;
}

/** The merged environment, so a caller cannot forget .env is part of it. */
export function environmentSources(): Record<string, string> {
  return mergedEnvironment();
}

/**
 * One reference through the stored layer, then the environment. Used by
 * providers.ts when a provider names apiKeyEnv; returns undefined while
 * unconfigured so the caller can fail loud instead of guessing.
 */
export async function resolveRef(ref: string): Promise<SecretHit | undefined> {
  const document = await loadSecrets();
  return resolveSecret(ref, { stored: document.refs, env: environmentSources() });
}

/**
 * What a status line may say about one reference: configured or not, which
 * layer answers, and a masked preview of a stored value. Never the value.
 */
export async function describeRef(ref: string): Promise<RefDescription> {
  const document = await loadSecrets();
  const hit = resolveSecret(ref, { stored: document.refs, env: environmentSources() });
  if (hit === undefined) return { configured: false, writable: true };
  return {
    configured: true,
    source: hit.source,
    writable: true,
    ...(hit.source === "stored" ? { masked: maskCredential(hit.value) } : {}),
  };
}
