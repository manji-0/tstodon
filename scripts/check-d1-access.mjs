#!/usr/bin/env node
// Fails when runtime code passes a type argument to a D1 result method
// (`.all<T>()`, `.first<T>()`, `.raw<T>()`): the argument is an unchecked
// cast the `consistent-type-assertions` rule cannot see. Parse rows with a
// Zod schema instead (`parseRows`, `schemaResult`). Also fails on a statement
// that goes round Drizzle or the D1 helpers: a string on `.prepare(`, or
// Drizzle's own D1 driver, whose reads `read-batching.ts` does not batch.
// Tests are not checked.
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

const ROOTS = [
  "packages/core/src",
  "packages/domain/src",
  "packages/worker/server",
  "packages/worker/app",
];
const SKIPPED_DIRECTORIES = new Set(["node_modules"]);
const TYPED_RESULT_CALL = /(?<!Promise)\.(all|first|raw)<[^()]*?>\s*\(/g;
/** `deps.prepare` is a delivery's own step, not D1's. */
const PREPARED_STRING = /(?<!deps)\.prepare\s*\(/g;
/** Who may prepare a string: the helper every statement runs through, and the proxy around it. */
const PREPARERS = new Set([
  "packages/worker/server/typed-sql.ts",
  "packages/worker/server/read-batching.ts",
]);
const D1_DRIVER = /from "(drizzle-orm\/d1|void\/db)"/g;

/**
 * @param {string} directory
 * @returns {Promise<string[]>}
 */
const sourceFiles = async (directory) => {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        return SKIPPED_DIRECTORIES.has(entry.name) ? [] : sourceFiles(full);
      }
      return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") ? [full] : [];
    }),
  );
  return nested.flat();
};

/**
 * @param {string} text
 * @param {number} index
 */
const lineOf = (text, index) => text.slice(0, index).split("\n").length;

const findings = [];
for (const file of (await Promise.all(ROOTS.map(sourceFiles))).flat()) {
  const text = await readFile(file, "utf8");
  for (const match of text.matchAll(TYPED_RESULT_CALL)) {
    findings.push(`${file}:${lineOf(text, match.index)}: .${match[1]}<…>() is an unchecked cast`);
  }
  for (const match of PREPARERS.has(file) ? [] : text.matchAll(PREPARED_STRING)) {
    findings.push(`${file}:${lineOf(text, match.index)}: .prepare() takes SQL past Drizzle`);
  }
  for (const match of text.matchAll(D1_DRIVER)) {
    findings.push(`${file}:${lineOf(text, match.index)}: ${match[1]} runs statements unbatched`);
  }
}

if (findings.length > 0) {
  console.error(findings.join("\n"));
  console.error(
    `\n${findings.length} D1 call(s) break the rules of docs/architecture/drizzle-conventions.md. Parse rows with a Zod schema (parseRows / schemaResult), and run Drizzle statements through typed-sql.ts.`,
  );
  process.exit(1);
}
