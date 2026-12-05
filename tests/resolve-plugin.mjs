/**
 * Two things Node needs to run the kernel:
 * 1. An extensionless relative import → tries .ts / .tsx / /index.ts in turn
 *    (nsh's bundler does this; Node does not).
 * 2. .ts / .tsx → strip the types, then hand it to Node (Node only strips
 *    types for an explicit .ts specifier; anything resolved here goes here).
 *
 * Test process only; the source stays as it is.
 */

import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { stripTypeScriptTypes } from "node:module";

const CANDIDATES = [".ts", ".tsx", "/index.ts", "/index.tsx"];

export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith(".") && !/\.[a-z]+$/i.test(specifier)) {
    const basePath = fileURLToPath(new URL(specifier, context.parentURL));
    for (const suffix of CANDIDATES) {
      const candidate = basePath + suffix;
      if (fs.existsSync(candidate)) {
        return { url: new URL("file://" + encodeURI(candidate)).href, shortCircuit: true, format: "module" };
      }
    }
  }
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (url.endsWith(".ts") || url.endsWith(".tsx")) {
    const source = fs.readFileSync(fileURLToPath(url), "utf8");
    const code = stripTypeScriptTypes(source, { mode: "strip" });
    return { format: "module", source: code, shortCircuit: true };
  }
  return nextLoad(url, context);
}
