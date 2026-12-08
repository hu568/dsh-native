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
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stripTypeScriptTypes } from "node:module";

/**
 * 依次试的四个落点。拼路径一律交给 node:path：Windows 的 "D:\x\y" 用 "/" 拼
 * index 文件不会出错，但手写 "file://" + 路径会拼出 file://D:%5Cx%5Cy，
 * URL 直接判非法（TypeError: Invalid URL）。转换也一律用 pathToFileURL。
 */
const CANDIDATES = [
  (base) => base + ".ts",
  (base) => base + ".tsx",
  (base) => join(base, "index.ts"),
  (base) => join(base, "index.tsx"),
];

export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith(".") && !/\.[a-z]+$/i.test(specifier)) {
    const basePath = fileURLToPath(new URL(specifier, context.parentURL));
    for (const candidateAt of CANDIDATES) {
      const candidate = candidateAt(basePath);
      if (fs.existsSync(candidate)) {
        return { url: pathToFileURL(candidate).href, shortCircuit: true, format: "module" };
      }
    }
  }
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  // 只看 pathname，带上 ?query / #hash 的 url 也能认出来。
  if (/\.(ts|tsx)$/i.test(new URL(url).pathname)) {
    const source = fs.readFileSync(fileURLToPath(url), "utf8");
    const code = stripTypeScriptTypes(source, { mode: "strip" });
    return { format: "module", source: code, shortCircuit: true };
  }
  return nextLoad(url, context);
}
