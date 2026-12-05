/**
 * Node's ESM resolver does not add `.ts` to an extensionless import (nsh's
 * bundler does). This hook adds it, so the kernel code runs in Node **as it
 * is** — no source change just for tests.
 *
 * Test process only: `node --import ./tests/resolve-hook.mjs --test`.
 */

import { register } from "node:module";
import { pathToFileURL } from "node:url";

register(pathToFileURL(import.meta.filename).href + "/../resolve-plugin.mjs");
