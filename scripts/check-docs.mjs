#!/usr/bin/env node
/**
 * Every relative link in README.md and docs/ has to point at a file that is
 * there, and every #anchor at a heading that exists.
 *
 * Code fences are skipped: their contents are examples, not links.
 *
 * Usage: node scripts/check-docs.mjs
 */
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, resolve, dirname } from "node:path";

const root = resolve(".");
const files = [
  "README.md",
  ...readdirSync(join(root, "docs"))
    .filter((name) => name.endsWith(".md"))
    .map((name) => join("docs", name)),
];

/** The file's text without its fenced code blocks. */
function prose(source) {
  const out = [];
  let fenced = false;
  for (const line of source.split("\n")) {
    if (/^\s*```/.test(line)) {
      fenced = !fenced;
      out.push("");
      continue;
    }
    out.push(fenced ? "" : line);
  }
  return out.join("\n");
}

/** GitHub's heading slug, near enough for the anchors this repo writes. */
function slug(text) {
  return text
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-")
    .replace(/[^\p{L}\p{N}_-]/gu, "");
}

function hasHeading(text, anchor) {
  for (const line of text.split("\n")) {
    const match = /^#{1,6}\s+(.*)$/.exec(line);
    if (match !== null && slug(match[1]) === anchor) return true;
  }
  return false;
}

let checked = 0;
let broken = 0;

for (const file of files) {
  const text = prose(readFileSync(join(root, file), "utf8"));
  for (const match of text.matchAll(/(?<!!)\[[^\]]*\]\(([^)\s]+)\)/g)) {
    const target = match[1];
    if (/^(https?:|mailto:)/.test(target)) continue;
    checked += 1;
    const [pathPart, anchor] = target.split("#");
    if (pathPart.length === 0) {
      if (anchor && !hasHeading(text, anchor)) {
        console.log("MISSING ANCHOR " + file + " -> " + target);
        broken += 1;
      }
      continue;
    }
    const path = pathPart.startsWith("/")
      ? join(root, pathPart)
      : resolve(join(root, dirname(file)), pathPart);
    if (!existsSync(path)) {
      console.log("MISSING FILE   " + file + " -> " + target);
      broken += 1;
      continue;
    }
    if (anchor && !hasHeading(prose(readFileSync(path, "utf8")), anchor)) {
      console.log("MISSING ANCHOR " + file + " -> " + target);
      broken += 1;
    }
  }
}

console.log("links checked: " + checked + ", broken: " + broken);
process.exit(broken === 0 ? 0 : 1);
