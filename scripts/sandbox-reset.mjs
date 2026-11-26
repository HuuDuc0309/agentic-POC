#!/usr/bin/env node
/**
 * Recreate `sandbox/` from `fixtures/sample-repo/`.
 *
 * The sandbox is disposable on purpose: evals need a known-good start state, and
 * an agent with write access will eventually leave it in a broken state. Deleting
 * and re-copying is simpler and more reliable than trying to revert.
 */

import { cp, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const source = resolve(root, "fixtures/sample-repo");
const target = resolve(root, "sandbox");

await rm(target, { recursive: true, force: true });
await cp(source, target, { recursive: true });

console.log(`sandbox reset: ${source} -> ${target}`);
