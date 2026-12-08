/** The tool contract: a name, a description, a JSON Schema and a string result. */

import { isAbsolute, resolve } from "path";
import { realFs } from "../fs";
import type { FsLike } from "../fs";

/** The file system this call should touch: the injected one, or the real one. */
export function fsOf(ctx: ToolContext): FsLike {
  return ctx.fs ?? realFs;
}

/** Where a tool runs: relative paths resolve against \`cwd\`. */
export interface ToolContext {
  cwd: string;
  /** Which fs to touch; the real \`fs/promises\` when absent. */
  fs?: FsLike;
  /** Runs a shell command; the real one when absent. */
  exec?: Exec;
  /** Runs a PowerShell command; the real one when absent. Injected separately, so a test can drive the pwsh tool without a PowerShell on the host. */
  pwsh?: PwshExec;
  /** Aborts the tool's work when the user interrupts the turn. */
  signal?: AbortSignal;
}

/** What a shell command produced. */
export interface ExecResult {
  stdout: string;
  stderr: string;
  /** The exit status, \`null\` when a signal ended the child. */
  code: number | null;
  /**
   * The runtime ended it at its deadline. Optional — a fake \`Exec\` in a test
   * need not model it — but the real runner always sets it when it happens,
   * because on Windows a force-kill is exit code 1 with no signal: the number
   * alone cannot tell "timed out" from "the command failed".
   */
  timedOut?: boolean;
  /** This process ended it because the turn was aborted. */
  aborted?: boolean;
}

/** Runs \`command\` in \`cwd\`, ending it after \`timeoutMs\` or when \`signal\` aborts. */
export type Exec = (command: string, cwd: string, timeoutMs: number, signal?: AbortSignal) => Promise<ExecResult>;

/**
 * What one PowerShell command produced. The three extras exist because the
 * shell tool has to tell the model *how* a command ended: Windows reports a
 * force-kill as exit code 1 with no signal, so the exit status alone cannot
 * separate "the command failed" from "we stopped it".
 */
export interface PwshResult extends ExecResult {
  /** The runtime ended it at its deadline instead of the command exiting. */
  timedOut: boolean;
  /** The caller's abort ended it. */
  aborted: boolean;
  /** The executable that ran it: the first candidate that actually launched. */
  executable: string;
}

/**
 * Runs \`command\` through PowerShell in \`cwd\`. A second seam next to
 * \`Exec\` rather than a flag on it: a bash string and a PowerShell string are
 * different languages with different argv, and only this one has to say which
 * \`pwsh\` ran and whether a kill was ours.
 */
export type PwshExec = (
  command: string,
  cwd: string,
  timeoutMs: number,
  signal?: AbortSignal,
) => Promise<PwshResult>;

/** Clips each line to \`maxLineLength\` and marks where it was cut. */
export function clipLines(text: string, maxLineLength: number): string {
  if (maxLineLength <= 0) return text;
  return text
    .split("\n")
    .map((line) => (line.length > maxLineLength ? line.slice(0, maxLineLength) + " [truncated]" : line))
    .join("\n");
}

/** The JSON Schema of a tool's arguments, as the chat API wants it. */
export interface ToolParameters {
  type: "object";
  properties: Record<string, unknown>;
  required?: string[];
  additionalProperties?: boolean;
}

export interface Tool {
  name: string;
  description: string;
  parameters: ToolParameters;
  run(args: Record<string, unknown>, ctx: ToolContext): Promise<string>;
}

/** Resolves \`path\` against the context: relative paths follow \`ctx.cwd\`. */
export function resolvePath(ctx: ToolContext, path: string): string {
  return isAbsolute(path) ? path : resolve(ctx.cwd, path);
}

/** A required non-empty string argument. */
export function reqString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== "string" || value.length === 0) throw new Error(`missing argument: ${key}`);
  return value;
}

/** A required string argument that may be empty. */
export function reqText(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== "string") throw new Error(`missing argument: ${key}`);
  return value;
}

/** An optional string argument that may be empty. */
export function optText(args: Record<string, unknown>, key: string, fallback = ""): string {
  const value = args[key];
  return typeof value === "string" ? value : fallback;
}

/** An optional string argument, for readability at call sites. */
export const optString = optText;

/** An optional number argument, accepting numeric strings from the model. */
export function optNumber(args: Record<string, unknown>, key: string, fallback: number): number {
  const value = args[key];
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

/** An optional boolean argument, accepting \`"true"\` / \`"false"\`. */
export function optBoolean(args: Record<string, unknown>, key: string, fallback: boolean): boolean {
  const value = args[key];
  if (typeof value === "boolean") return value;
  if (value === "true") return true;
  if (value === "false") return false;
  return fallback;
}

/** \`err.code\` when the runtime attached one, else "". */
export function errorCode(err: unknown): string {
  if (typeof err === "object" && err !== null && "code" in err) {
    const code = (err as { code?: unknown }).code;
    if (typeof code === "string") return code;
  }
  return "";
}

/** A one-line description of a thrown value. */
export function errorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  return String(err);
}