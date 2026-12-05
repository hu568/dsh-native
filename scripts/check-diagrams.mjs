#!/usr/bin/env node
/**
 * Every ```mermaid block in docs/ has to parse **and** draw.
 *
 * Both halves matter: mermaid catches its own syntax errors and draws an error
 * diagram instead of throwing, so a render that "succeeded" may still be a
 * failure. This script checks for that marker explicitly, and reports the
 * diagram type and viewBox of everything it drew.
 *
 * There is no browser on a headless machine, so a jsdom document stands in for
 * one. jsdom has no layout engine: the measurements below are crude estimates
 * (`getBBox` from the text, the root box from the union of what was drawn).
 * That is enough to catch a diagram that cannot render and one whose nodes
 * would land on top of each other; it is not a pixel-perfect preview.
 *
 * Usage:
 *   node scripts/check-diagrams.mjs [docsDir] [outDir]
 *
 * Dependencies are not part of this app (it ships without node_modules), so
 * install them somewhere ignored by git and point NODE_PATH at them:
 *   mkdir -p TMP/mermaid && cd TMP/mermaid && npm init -y && npm i mermaid jsdom
 *   NODE_PATH=$PWD/TMP/mermaid/node_modules node scripts/check-diagrams.mjs
 */
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";

/**
 * The deps live outside this app (it ships without node_modules), so they are
 * looked up next to the docs tooling first, then the ordinary way. Node 22+
 * can require() an ESM package, which is how mermaid loads here.
 */
const requireHere = createRequire(import.meta.url);
const requireTmp = createRequire(join(process.cwd(), "TMP", "mermaid", "package.json"));

function load(name) {
  for (const attempt of [() => requireTmp(name), () => requireHere(name)]) {
    try {
      const loaded = attempt();
      return loaded?.default ?? loaded;
    } catch {
      // Fall through to the next attempt; the hint below covers both failing.
    }
  }
  console.error(
    "cannot find " + name + ": install it first\n" +
    "  mkdir -p TMP/mermaid && cd TMP/mermaid && npm init -y && npm i mermaid jsdom",
  );
  process.exit(2);
}

const { JSDOM } = load("jsdom");
const docsDir = resolve(process.argv[2] ?? "docs");
const outDir = resolve(process.argv[3] ?? join("TMP", "mermaid", "out"));

// ---- a DOM for mermaid to draw into -------------------------------------

const dom = new JSDOM("<!doctype html><html><body></body></html>", { pretendToBeVisual: true });
const define = (target, name, value) =>
  Object.defineProperty(target, name, { value, configurable: true, writable: true });

for (const name of ["window", "document", "navigator"]) define(globalThis, name, dom.window[name]);
define(globalThis, "Element", dom.window.Element);
define(globalThis, "HTMLElement", dom.window.HTMLElement);
define(globalThis, "SVGElement", dom.window.SVGElement);
define(globalThis, "Node", dom.window.Node);
define(globalThis, "DOMParser", dom.window.DOMParser);
define(globalThis, "XMLSerializer", dom.window.XMLSerializer);
define(globalThis, "CSSStyleSheet", dom.window.CSSStyleSheet ?? class CSSStyleSheet { replaceSync() {} });
define(globalThis, "MutationObserver", dom.window.MutationObserver);
define(globalThis, "getComputedStyle", dom.window.getComputedStyle.bind(dom.window));

const FONT = 7;
/** A CJK glyph is about twice as wide as a Latin one at the same size. */
const WIDE = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/;

/**
 * A crude text measurement. HTML labels keep their line breaks in `<br/>` and
 * `<p>`, not in `textContent`, so those are counted too: underestimating a
 * node's height makes the preview look like the diagram overlaps itself.
 */
function measure(el) {
  const html = typeof el.innerHTML === "string" ? el.innerHTML : "";
  const broken = html
    .replace(/<\/p>\s*<p[^>]*>/g, "\n")
    .replace(/<br\s*\/?>/g, "\n")
    .replace(/<[^>]+>/g, "");
  const source = (broken.trim().length > 0 ? broken : el.textContent ?? "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ");
  const lines = source.split("\n").map((line) => line.trim());
  const kept = lines.length === 0 ? [""] : lines;
  const width = Math.max(
    24,
    ...kept.map((line) =>
      [...line].reduce((sum, ch) => sum + (WIDE.test(ch) ? 13 : FONT), 0),
    ),
  );
  return { w: Math.min(700, width), h: Math.max(20, kept.length * 18) };
}

const num = (value, fallback) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
const SVGProto = dom.window.SVGElement.prototype;

SVGProto.getBBox = function getBBox() {
  if ((this.tagName ?? "").toLowerCase() !== "svg") {
    const box = measure(this);
    return { x: 0, y: 0, width: box.w, height: box.h };
  }
  // The root box is the union of everything drawn: each element's size,
  // offset by the chain of translate() above it.
  let minX = 0;
  let minY = 0;
  let maxX = 0;
  let maxY = 0;
  const walk = (node, ox, oy, depth) => {
    if (depth > 40) return;
    let x = ox;
    let y = oy;
    const translate = /translate\(\s*([-\d.]+)[,\s]+([-\d.]+)/.exec(node.getAttribute?.("transform") ?? "");
    if (translate !== null) {
      x += Number(translate[1]);
      y += Number(translate[2]);
    }
    const tag = (node.tagName ?? "").toLowerCase();
    if (tag === "rect" || tag === "foreignobject" || tag === "circle" || tag === "ellipse") {
      const twice = tag === "circle" ? 2 : 1;
      const width = num(node.getAttribute("width") ?? node.getAttribute("r"), 0) * twice;
      const height = num(node.getAttribute("height") ?? node.getAttribute("r"), 0) * twice;
      const left = x + num(node.getAttribute("x") ?? node.getAttribute("cx"), 0);
      const top = y + num(node.getAttribute("y") ?? node.getAttribute("cy"), 0);
      minX = Math.min(minX, left);
      minY = Math.min(minY, top);
      maxX = Math.max(maxX, left + width);
      maxY = Math.max(maxY, top + height);
    } else if (tag === "text" || tag === "tspan") {
      const box = measure(node);
      const left = x + num(node.getAttribute("x"), 0);
      const top = y + num(node.getAttribute("y"), 0);
      minX = Math.min(minX, left - box.w / 2);
      maxX = Math.max(maxX, left + box.w / 2);
      minY = Math.min(minY, top - box.h / 2);
      maxY = Math.max(maxY, top + box.h / 2);
    }
    for (const child of node.children ?? []) walk(child, x, y, depth + 1);
  };
  for (const child of this.children) walk(child, 0, 0, 0);
  return {
    x: Number.isFinite(minX) ? minX - 16 : 0,
    y: Number.isFinite(minY) ? minY - 16 : 0,
    width: Number.isFinite(maxX - minX) ? Math.max(180, maxX - minX + 32) : 320,
    height: Number.isFinite(maxY - minY) ? Math.max(80, maxY - minY + 32) : 240,
  };
};
SVGProto.getComputedTextLength = function getComputedTextLength() {
  return measure(this).w;
};
// dagre asks for these to place edge labels; jsdom does not implement them.
SVGProto.getTotalLength = function getTotalLength() {
  return 120;
};
SVGProto.getPointAtLength = function getPointAtLength(at) {
  return { x: at, y: at };
};
SVGProto.getScreenCTM = function getScreenCTM() {
  return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0, inverse() { return this; }, multiply() { return this; } };
};
SVGProto.createSVGPoint = function createSVGPoint() {
  return { x: 0, y: 0, matrixTransform() { return { x: 0, y: 0 }; } };
};
dom.window.HTMLElement.prototype.getBoundingClientRect = function getBoundingClientRect() {
  const box = measure(this);
  // An edge label is a wrapping div: cap it the way one would be capped.
  return { x: 0, y: 0, width: Math.min(260, box.w), height: box.h, top: 0, left: 0, right: box.w, bottom: box.h };
};

const mermaid = load("mermaid");

mermaid.initialize({
  startOnLoad: false,
  securityLevel: "loose",
  fontFamily: "sans-serif",
  // The classic look keeps edges drawable by librsvg, which cannot render a
  // negative dasharray; htmlLabels off keeps labels as real SVG text.
  flowchart: { htmlLabels: false, useMaxWidth: false, look: "classic" },
  sequence: { useMaxWidth: false },
  state: { useMaxWidth: false },
  themeVariables: { fontSize: "14px" },
});

// ---- the docs themselves ------------------------------------------------

/** Every fenced block in a markdown file, with the line it starts on. */
function fences(text) {
  const lines = text.split("\n");
  const found = [];
  let open = null;
  for (let i = 0; i < lines.length; i += 1) {
    const match = /^\s*```\s*([\w.+-]*)\s*$/.exec(lines[i]);
    if (match === null) {
      if (open !== null) open.body.push(lines[i]);
      continue;
    }
    if (open === null) {
      open = { lang: match[1], start: i + 1, body: [] };
    } else {
      found.push({ lang: open.lang, line: open.start, body: open.body.join("\n") });
      open = null;
    }
  }
  return found;
}

mkdirSync(outDir, { recursive: true });
const files = readdirSync(docsDir).filter((name) => name.endsWith(".md")).sort();
let total = 0;
let failed = 0;

for (const name of files) {
  const text = readFileSync(join(docsDir, name), "utf8");
  for (const fence of fences(text)) {
    if (fence.lang !== "mermaid") continue;
    total += 1;
    const label = name + ":" + fence.line;
    try {
      const parsed = await mermaid.parse(fence.body);
      const { svg } = await mermaid.render("d" + total, fence.body);
      if (!svg || !svg.includes("<svg")) throw new Error("render produced no svg");
      // mermaid draws its own error diagram instead of throwing: that is a
      // failed render, not a rendered one.
      if (svg.includes('aria-roledescription="error"') || svg.includes('class="error-text"')) {
        throw new Error("mermaid drew its error diagram");
      }
      const type = parsed.diagramType ?? "?";
      const viewBox = /viewBox="([^"]*)"/.exec(svg)?.[1] ?? "?";
      const base = name.replace(/\.md$/, "") + "-" + fence.line + "-" + type;
      writeFileSync(join(outDir, base + ".svg"), svg);
      console.log("  ok   " + label.padEnd(28) + " [" + type + "] viewBox=" + viewBox);
    } catch (err) {
      failed += 1;
      const detail = String(err.message ?? err).split("\n").slice(0, 8).join("\n       ");
      console.log("  FAIL " + label + "\n       " + detail);
    }
  }
}

console.log("\nmermaid blocks: " + total + ", rendered: " + (total - failed) + ", failed: " + failed);
console.log("svg written to " + outDir);
process.exit(failed === 0 ? 0 : 1);