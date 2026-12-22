#!/usr/bin/env node
// Runs one Mastodon API scenario against tstodon and cfwdon side by side and
// prints a Markdown table. See docs/architecture/d1-query-counts.md#run-both-servers-side-by-side.
//
//   pnpm bench:compare                      build both, 20 runs per request
//   pnpm bench:compare --no-build           reuse both builds
//   pnpm bench:compare --d1-rtt 5           delay each D1 call by 5 ms, as a deployed D1 would
//   pnpm bench:compare --noise 20000        first add 20,000 unrelated statuses
//   pnpm bench:compare --only home --sql    only matching requests, with their statements
//   pnpm bench:compare --server tstodon     one server (repeatable)
//   pnpm bench:compare --server before --server tstodon --before <copy of packages/worker/dist>
//                                           this checkout against an earlier build of it
//   pnpm bench:compare --cfwdon ../cfwdon --cfwdon-ref HEAD   which cfwdon commit
//   pnpm bench:compare --json out.json      also write every sample
import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { cpus, loadavg } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { people, prepare } from "./scenario.mjs";
import { cache, cfwdon, root, tstodon } from "./servers.mjs";

/** @typedef {import("./scenario.mjs").Call} Call */
/** @typedef {import("./scenario.mjs").Step} Step */
/** @typedef {import("./servers.mjs").Server} Server */
/** @typedef {{ statements: number, rounds: number, rowsRead: number, rowsWritten: number, doRequests: number, queueMessages: number, sql: string[] }} Tally */
/** @typedef {{ ms: number, items: number | undefined, bytes: number, before: Tally, total: Tally }} Sample */

const { values } = parseArgs({
  options: {
    runs: { type: "string", default: "20" },
    "d1-rtt": { type: "string", default: "0" },
    noise: { type: "string", default: "0" },
    only: { type: "string", default: "" },
    server: { type: "string", multiple: true, default: ["tstodon", "cfwdon"] },
    before: { type: "string" },
    cfwdon: { type: "string", default: path.resolve(root, "../cfwdon") },
    "cfwdon-ref": { type: "string", default: "HEAD" },
    build: { type: "boolean", default: true },
    sql: { type: "boolean", default: false },
    json: { type: "string" },
  },
  allowNegative: true,
});
const runs = Number(values.runs);
const build = values.build;

const wrangler = path.join(root, "node_modules/.bin/wrangler");

/**
 * A `--persist-to` directory with every migration applied, kept by the
 * migrations' digest: applying cfwdon's takes far longer than copying it.
 * @param {Server} server
 */
const migrated = (server) => {
  const hash = createHash("sha256").update(server.database);
  for (const file of readdirSync(server.migrations).sort()) {
    hash.update(`${file}\0`).update(readFileSync(path.join(server.migrations, file)));
  }
  const template = path.join(cache, "d1", `${server.name}-${hash.digest("hex").slice(0, 16)}`);
  if (!existsSync(template)) {
    const building = `${template}.${process.pid}`;
    execFileSync(
      wrangler,
      ["d1", "migrations", "apply", server.database, "--local"].concat(
        ["--config", server.configFile],
        ["--persist-to", building],
      ),
      { cwd: root, stdio: ["ignore", "ignore", "inherit"] },
    );
    renameSync(building, template);
  }
  return template;
};

/** @type {(() => void)[]} */
const stops = [];
const stopAll = () => {
  for (const stop of stops.splice(0)) stop();
};
process.on("exit", stopAll);
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => process.exit(1));

/**
 * @param {Server} server
 * @param {number} port
 */
const start = async (server, port) => {
  const origin = `http://localhost:${port}`;
  const state = path.join(cache, "state", server.name);
  rmSync(state, { recursive: true, force: true });
  cpSync(migrated(server), state, { recursive: true });
  const log = path.join(cache, `${server.name}.log`);
  const output = openSync(log, "w");
  const vars = { ...server.vars(origin), BENCH_D1_RTT_MS: values["d1-rtt"] };
  const child = spawn(
    wrangler,
    [
      "dev",
      ...["--config", server.configFile],
      ...["--port", String(port), "--ip", "localhost", "--inspector-port", "0"],
      ...["--persist-to", state],
      ...Object.entries(vars).flatMap(([name, value]) => ["--var", `${name}:${value}`]),
      "--show-interactive-dev-session=false",
    ],
    // Its own process group, so `stop` also ends the workerd it starts.
    { cwd: root, detached: true, stdio: ["ignore", output, output] },
  );
  let running = true;
  child.on("exit", () => {
    running = false;
  });
  stops.push(() => {
    if (running && child.pid !== undefined) process.kill(-child.pid, "SIGTERM");
  });

  /** @returns {Promise<{ total: Tally, atResponse?: Tally, busy: boolean }>} */
  const meter = async () => {
    const response = await fetch(`${origin}/__meter`);
    return JSON.parse(await response.text());
  };
  for (let tries = 0; ; tries += 1) {
    if (!running || tries > 600) throw new Error(`${server.name} did not start: see ${log}`);
    const up = await meter().then(
      () => true,
      () => false,
    );
    if (up) break;
    await sleep(100);
  }

  /** @param {import("./servers.mjs").Statement[]} statements */
  const sql = async (statements) => {
    const response = await fetch(`${origin}/__sql`, {
      method: "POST",
      body: JSON.stringify(statements),
    });
    if (!response.ok) throw new Error(`${server.name} seed: ${await response.text()} (${log})`);
  };

  /** @param {Call} call */
  const send = async ({ who, method, path: target, body }) => {
    const startedAt = performance.now();
    const response = await fetch(origin + target, {
      method,
      headers: {
        Authorization: `Bearer ${who.token}`,
        "CF-Connecting-IP": "203.0.113.7",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await response.text();
    const ms = performance.now() - startedAt;
    if (!response.ok) {
      throw new Error(`${server.name} ${method} ${target}: ${response.status} ${text} (${log})`);
    }
    return { ms, text };
  };

  /**
   * What has run since the last call, once nothing has run for `quietMs`.
   * @param {number} quietMs
   */
  const settled = async (quietMs) => {
    const first = await meter();
    const total = { ...first.total };
    for (let quiet = !first.busy && quietMs === 0; !quiet;) {
      await sleep(quietMs);
      const next = await meter();
      total.statements += next.total.statements;
      total.rounds += next.total.rounds;
      total.rowsRead += next.total.rowsRead;
      total.rowsWritten += next.total.rowsWritten;
      total.doRequests += next.total.doRequests;
      total.queueMessages += next.total.queueMessages;
      quiet = !next.busy && next.total.statements === 0;
    }
    return { before: first.atResponse ?? first.total, total };
  };

  await sql(server.signIn(people));
  const steps = await prepare(async (call) => JSON.parse((await send(call)).text));
  if (Number(values.noise) > 0) await sql(server.noise(Number(values.noise), people));
  await settled(500);

  /**
   * @param {Step} step
   * @param {number} run
   * @param {number} quietMs
   * @returns {Promise<Sample>}
   */
  const measure = async (step, run, quietMs) => {
    const { ms, text } = await send(step.call(run));
    const counts = await settled(quietMs);
    if (step.undo) {
      await send(step.undo);
      await settled(quietMs);
    }
    const body = JSON.parse(text);
    const items = Array.isArray(body) ? body.length : body.descendants?.length;
    return { ms, items, bytes: text.length, ...counts };
  };
  return { server, steps, measure };
};

/** @param {number[]} numbers */
const quantiles = (numbers) => {
  const sorted = numbers.toSorted((a, b) => a - b);
  const at = (/** @type {number} */ q) => sorted[Math.ceil(q * sorted.length) - 1] ?? Number.NaN;
  return { p50: at(0.5), p10: at(0.1), p90: at(0.9) };
};

mkdirSync(path.join(cache, "d1"), { recursive: true });
/** @type {Server[]} */
const servers = [];
for (const name of values.server) {
  if (name === "tstodon") servers.push(tstodon({ build }));
  else if (name === "before" && values.before !== undefined)
    servers.push(tstodon({ build, before: path.resolve(values.before) }));
  else if (name === "cfwdon")
    servers.push(await cfwdon({ build, source: values.cfwdon, ref: values["cfwdon-ref"] }));
  else throw new Error(`unknown server ${name}: use tstodon, cfwdon, or before with --before`);
}
const load = loadavg()[0] ?? 0;
/** @type {Awaited<ReturnType<typeof start>>[]} */
const instances = [];
for (const [index, server] of servers.entries()) {
  instances.push(await start(server, 8801 + index));
}

/** @type {{ label: string, samples: Record<string, Sample[]> }[]} */
const results = [];
for (const { kind, warmups, count, quietMs } of /** @type {const} */ ([
  { kind: "reads", warmups: 5, count: runs, quietMs: 20 },
  // A write's queue jobs start after its response, so wait longer for them.
  { kind: "writes", warmups: 2, count: Math.min(runs, 10), quietMs: 100 },
])) {
  for (const [index, { label }] of (instances[0]?.steps[kind] ?? []).entries()) {
    if (!label.includes(values.only)) continue;
    /** @type {Record<string, Sample[]>} */
    const samples = Object.fromEntries(servers.map(({ name }) => [name, []]));
    for (let run = -warmups; run < count; run += 1) {
      // Alternate which server goes first, so drift favours neither.
      for (const { server, steps, measure } of run % 2 === 0 ? instances : instances.toReversed()) {
        const step = steps[kind][index];
        if (!step) throw new Error(`${server.name} has no ${label}`);
        const sample = await measure(step, run, quietMs);
        if (run >= 0) samples[server.name]?.push(sample);
      }
    }
    results.push({ label, samples });
    process.stderr.write(".");
  }
}
process.stderr.write("\n");
stopAll();

console.log(servers.map(({ name, version }) => `${name} ${version}`).join(", "));
console.log(
  `${runs} runs (writes at most 10), D1 round trip +${values["d1-rtt"]} ms, noise ${values.noise}, ` +
    `load ${load.toFixed(1)} on ${cpus().length} cores\n`,
);
const heads = servers.flatMap(({ name }) =>
  ["ms p50 (p10-p90)", "stmts / rounds", "after", "rows r / w", "DO / queue"].map(
    (column) => `${name} ${column}`,
  ),
);
console.log(`| Request | ${heads.join(" | ")} |`);
console.log(`| --- |${" ---: |".repeat(heads.length)}`);
const mismatches = [];
for (const { label, samples } of results) {
  const cells = [];
  for (const { name } of servers) {
    const own = samples[name] ?? [];
    const mid = (/** @type {(sample: Sample) => number} */ pick) => quantiles(own.map(pick)).p50;
    const ms = quantiles(own.map((sample) => sample.ms));
    cells.push(
      `${ms.p50.toFixed(1)} (${ms.p10.toFixed(1)}-${ms.p90.toFixed(1)})`,
      `${mid((s) => s.before.statements)} / ${mid((s) => s.before.rounds)}`,
      `${mid((s) => s.total.statements - s.before.statements)}`,
      `${mid((s) => s.total.rowsRead)} / ${mid((s) => s.total.rowsWritten)}`,
      `${mid((s) => s.total.doRequests)} / ${mid((s) => s.total.queueMessages)}`,
    );
  }
  console.log(`| ${label} | ${cells.join(" | ")} |`);
  const items = servers.map(({ name }) => samples[name]?.at(-1)?.items);
  if (new Set(items).size > 1) mismatches.push(`${label}: ${items.join(" vs ")} items`);
}
// A server that answers with less does less work: such a row compares nothing.
for (const line of mismatches) console.log(`\nDIFFERENT ANSWERS ${line}`);
if (values.sql) {
  for (const { label, samples } of results) {
    for (const { name } of servers) {
      console.log(`\n${name} ${label} (+ starts a round, | is in the batch above; start-end ms)`);
      for (const line of samples[name]?.at(-1)?.before.sql ?? []) console.log(`  ${line}`);
    }
  }
}
if (values.json) {
  writeFileSync(values.json, `${JSON.stringify({ options: values, load, results }, null, 2)}\n`);
}
process.exit(0);
