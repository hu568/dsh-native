/**
 * Node's ESM resolver does not add `.ts` to an extensionless import (nsh's
 * bundler does). This hook adds it, so the kernel code runs in Node **as it
 * is** — no source change just for tests.
 *
 * Test process only: `node --import ./tests/resolve-hook.mjs --test`.
 */

import { register } from "node:module";

// 用 URL 相对解析，而不是给文件名拼 "/../"：后者在 Windows 上多绕一层，
// 读起来也像是假设路径分隔符是 "/"。
register(new URL("./resolve-plugin.mjs", import.meta.url).href);
