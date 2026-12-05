/**
 * Skills: directories a repository (or the user) declares, each with a
 * SKILL.md whose frontmatter names it and whose body says how to do it.
 *
 * There is no plugin loading and no watcher: discovery reads a few well-known
 * directories once per call, so the list in the system message stays honest.
 *
 * Search order, nearest first, so a duplicate name is shadowed by the closer
 * copy:
 *
 * 1. <workdir>/.agents/skills;
 * 2. <repo>/.agents/skills — the first directory above <workdir> that holds a .git;
 * 3. <home>/.agents/skills — only when the host grants a home directory.
 *
 * Every step is read-only and tolerant: a missing directory, an unreadable
 * file or a SKILL.md without frontmatter yields "no skill", never an error.
 */

import os from "os";
import process from "process";
import { cleanPath, parentOf, realFs } from "./fs";
import type { DirentLike, FsLike } from "./fs";
import { workdir } from "./paths";

/** Where a skill was found; nearest first. */
export type SkillSource = "workdir" | "repo" | "user" | "explicit";

/** One discovered skill: what names it, and where its SKILL.md is. */
export interface Skill {
  /** The frontmatter name, or the directory name when it is missing. */
  name: string;
  /** The frontmatter description, or "" when it is missing. */
  description: string;
  /** The skill's own directory, as found; absolute when the root was. */
  dir: string;
  /** The SKILL.md this skill was read from. */
  file: string;
  /** Which root it came from. */
  source: SkillSource;
}

/** One search root: its skills directory and what it means. */
export interface SkillRoot {
  dir: string;
  source: SkillSource;
}

/** What discovery needs; every field has a default, so a caller passes only what it changes. */
export interface SkillOptions {
  /** The file system to read; the real one when absent. */
  fs?: FsLike;
  /** The working directory the search starts at; workdir() when absent. */
  workdir?: string;
  /** Where the user-level skills live; the home directory when absent, skipped when there is none. */
  homeDir?: string;
  /** Replaces the computed roots entirely, still nearest first; for tests and hosts. */
  roots?: SkillRoot[];
}

/** The frontmatter and body of one SKILL.md. */
export interface SkillDocument {
  name: string;
  description: string;
  /** Everything after the closing ---, without the blank line under it. */
  body: string;
}

/** A path under base, normalized the way cleanPath does. */
function under(base: string, ...parts: string[]): string {
  return cleanPath(base + "/" + parts.join("/"));
}

/**
 * The native home directory, or "" when the host grants none. nsh throws
 * ERR_ACCESS_DENIED unless nsh.json says capabilities.homeDir, and the web
 * target has no home at all; both cases are "no user skills", not an error.
 */
export function homeDirectory(): string {
  try {
    const dir = os.homedir();
    if (typeof dir === "string" && dir.trim().length > 0) return cleanPath(dir.trim());
  } catch {
    // Not granted, or no home on this platform.
  }
  try {
    const env = process.env as Record<string, string>;
    const home = env.HOME ?? env.USERPROFILE ?? "";
    if (typeof home === "string" && home.trim().length > 0) return cleanPath(home.trim());
  } catch {
    // No process environment to read.
  }
  return "";
}

/** The first directory at or above start that holds a .git, or "". */
export async function repoRoot(fs: FsLike, start: string): Promise<string> {
  let dir = cleanPath(start);
  while (dir.length > 0) {
    try {
      if (await fs.exists(under(dir, ".git"))) return dir;
    } catch {
      // An unreadable level is just a level without a .git.
    }
    if (dir === "/") return "";
    const up = parentOf(dir);
    if (up === dir) return "";
    dir = up;
  }
  return "";
}

/** Every root to search, nearest first, without duplicates. */
async function rootsOf(options: SkillOptions): Promise<SkillRoot[]> {
  if (options.roots !== undefined) return options.roots.filter((root) => root.dir.length > 0);
  const fs = options.fs ?? realFs;
  const base = cleanPath((options.workdir ?? workdir()).trim());
  const roots: SkillRoot[] = [];
  const seen = new Set<string>();
  const add = (dir: string, source: SkillSource): void => {
    if (dir.length === 0 || seen.has(dir)) return;
    seen.add(dir);
    roots.push({ dir, source });
  };
  if (base.length > 0) add(under(base, ".agents", "skills"), "workdir");
  const repo = base.length > 0 ? await repoRoot(fs, base) : "";
  if (repo.length > 0) add(under(repo, ".agents", "skills"), "repo");
  const home = options.homeDir === undefined ? homeDirectory() : cleanPath(options.homeDir.trim());
  if (home.length > 0) add(under(home, ".agents", "skills"), "user");
  return roots;
}

/** The value of a top-level YAML scalar: quotes stripped, a " #" comment dropped. */
function scalar(raw: string): string {
  let value = raw.trim();
  if (value.length === 0) return "";
  const quote = value[0];
  if ((quote === '"' || quote === "'") && value.endsWith(quote) && value.length >= 2) {
    return value.slice(1, -1);
  }
  // An unquoted scalar ends at " #", which is how YAML starts a comment.
  const comment = value.indexOf(" #");
  if (comment >= 0) value = value.slice(0, comment).trim();
  return value;
}

/**
 * Splits a SKILL.md into frontmatter and body. Only two top-level scalars are
 * read, name and description; every other field (nested maps, lists,
 * allowed-tools) is deliberately ignored, so this needs no YAML parser and
 * cannot break on one.
 *
 * A file without a closing --- has no frontmatter: the whole text is body.
 */
export function parseFrontmatter(text: string): SkillDocument {
  const source = text.replace(/\r\n?/g, "\n");
  const lines = source.split("\n");
  if (lines.length === 0 || lines[0].trim() !== "---") return { name: "", description: "", body: source };
  let end = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i].trim() === "---") {
      end = i;
      break;
    }
  }
  if (end < 0) return { name: "", description: "", body: source };
  let name = "";
  let description = "";
  for (const line of lines.slice(1, end)) {
    // An indented line belongs to a nested field, not to a top-level scalar.
    if (/^\s/.test(line)) continue;
    const match = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (match === null) continue;
    const key = match[1].toLowerCase();
    if (key === "name" && name.length === 0) name = scalar(match[2]);
    else if (key === "description" && description.length === 0) description = scalar(match[2]);
  }
  // The blank line separating frontmatter from the body is not content.
  const body = lines.slice(end + 1).join("\n").replace(/^\n+/, "");
  return { name, description, body };
}

/** Reads one SKILL.md, or null when it is missing or unreadable. */
async function readDocument(fs: FsLike, file: string): Promise<SkillDocument | null> {
  try {
    return parseFrontmatter(await fs.readFile(file, "utf8"));
  } catch {
    return null;
  }
}

/** Lists the skill directories of one root; an unreadable root is empty, not fatal. */
async function skillsUnder(fs: FsLike, root: SkillRoot): Promise<Skill[]> {
  let entries: DirentLike[];
  try {
    entries = await fs.readdir(root.dir);
  } catch {
    return [];
  }
  const found: Skill[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith(".")) continue;
    const dir = under(root.dir, entry.name);
    const file = under(dir, "SKILL.md");
    const document = await readDocument(fs, file);
    if (document === null) continue;
    found.push({
      // A directory name is always a usable fallback: the name is how the model
      // asks for the skill, so a missing field must not hide the whole skill.
      name: document.name.length > 0 ? document.name : entry.name,
      description: document.description,
      dir,
      file,
      source: root.source,
    });
  }
  return found;
}

/**
 * Every skill the search roots offer, one per name (nearest root wins), sorted
 * by name. Missing directories, unreadable files and missing frontmatter fields
 * simply mean fewer skills.
 */
export async function discoverSkills(options: SkillOptions = {}): Promise<Skill[]> {
  const fs = options.fs ?? realFs;
  const roots = await rootsOf(options);
  const byName = new Map<string, Skill>();
  for (const root of roots) {
    for (const skill of await skillsUnder(fs, root)) {
      // Nearest wins: the roots are already in that order, so the first one keeps the name.
      if (!byName.has(skill.name)) byName.set(skill.name, skill);
    }
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** The skill called name, or null when nothing declares it. */
export async function findSkill(name: string, options: SkillOptions = {}): Promise<Skill | null> {
  const wanted = name.trim();
  if (wanted.length === 0) return null;
  const skills = await discoverSkills(options);
  return skills.find((skill) => skill.name === wanted) ?? null;
}

/** The catalog as text: one bullet per skill, "- name: description"; "" when there are none. */
export function catalogText(skills: Skill[]): string {
  if (skills.length === 0) return "";
  const lines = ["Available skills (load one with the skill tool by name):"];
  for (const skill of skills) {
    lines.push(skill.description.length > 0 ? "- " + skill.name + ": " + skill.description : "- " + skill.name);
  }
  return lines.join("\n");
}

/**
 * The catalog for a system message, discovered now. A host whose system prompt
 * is built synchronously (AgentOptions.systemFor) awaits this once and then
 * formats with catalogText, since discovery touches the file system.
 */
export async function skillCatalogLine(options: SkillOptions = {}): Promise<string> {
  return catalogText(await discoverSkills(options));
}

export default discoverSkills;
