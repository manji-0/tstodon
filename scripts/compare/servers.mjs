// The two servers `pnpm bench:compare` runs: how each is built, the Wrangler
// config it runs with, and the SQL that signs in the scenario's accounts.
// Both run on this repository's Wrangler (one workerd), as release builds,
// with their own deployed bindings and compatibility date.
import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync } from "node:crypto";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { noiseSql } from "../../packages/worker/test/noise-sql.ts";

export const root = path.resolve(import.meta.dirname, "../..");
export const cache = path.join(root, ".cache/compare");

/**
 * @typedef {{ sql: string, params?: unknown[] }} Statement
 * @typedef {{ name: string, id: string, username: string, token: string }} Person
 * @typedef {{
 *   name: string,
 *   version: string,
 *   configFile: string,
 *   database: string,
 *   migrations: string,
 *   vars: (origin: string) => Record<string, string>,
 *   signIn: (people: Person[]) => Statement[],
 *   noise: (rows: number, people: Person[]) => Statement[],
 * }} Server
 */

/**
 * @param {string} command
 * @param {string[]} args
 * @param {string} cwd
 */
const run = (command, args, cwd) => execFileSync(command, args, { cwd, stdio: "inherit" });

/** @param {string} directory */
const revision = (directory) => {
  const git = (/** @type {string[]} */ ...args) =>
    execFileSync("git", ["-C", directory, ...args], { encoding: "utf8" }).trim();
  const changed = git("status", "--porcelain", "--untracked-files=no") !== "";
  return `${git("rev-parse", "--short", "HEAD")}${changed ? " + uncommitted changes" : ""}`;
};

/**
 * Put the metering entry and a config that runs it beside the built Worker.
 * @param {string} build
 * @param {Record<string, unknown>} config
 */
const wrap = (build, config) => {
  copyFileSync(path.join(import.meta.dirname, "entry.mjs"), path.join(build, "compare-entry.js"));
  const file = path.join(build, "compare.wrangler.json");
  writeFileSync(file, JSON.stringify({ ...config, main: "compare-entry.js" }, null, 2));
  return file;
};

/** High enough that no bucket refuses the run; every request is still counted. */
const RATE_LIMITS = JSON.stringify(
  Object.fromEntries(
    ["api_ip", "api_token", "api_account", "statuses", "reblogs", "follows"].map((bucket) => [
      bucket,
      { limit: 1_000_000, period: 3600 },
    ]),
  ),
);

/**
 * tstodon as this checkout builds it, or an earlier build of it: a copy of
 * `packages/worker/dist`, named in `before`.
 * @param {{ build: boolean, before?: string | undefined }} options
 * @returns {Server}
 */
export const tstodon = ({ build, before }) => {
  const worker = path.join(root, "packages/worker");
  if (build && before === undefined) {
    run(path.join(root, "node_modules/.bin/vp"), ["build"], worker);
  }
  const output = path.join(before ?? path.join(worker, "dist"), "ssr");
  const config = JSON.parse(readFileSync(path.join(output, "wrangler.json"), "utf8"));
  const migrations = path.join(worker, "app/db/migrations");
  config.d1_databases[0].migrations_dir = migrations;
  return {
    name: before === undefined ? "tstodon" : "before",
    version: before ?? revision(root),
    configFile: wrap(output, config),
    database: config.d1_databases[0].database_name,
    migrations,
    vars: (origin) => ({
      INSTANCE_DOMAIN: new URL(origin).host,
      INSTANCE_PUBLIC_ORIGIN: origin,
      SINGLE_USER_MODE: "false",
      BETTER_AUTH_SECRET: "bench-compare-better-auth-secret-not-for-production",
      RATE_LIMITS,
    }),
    signIn: (people) => {
      const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
      const publicKey = keys.publicKey.export({ type: "spki", format: "pem" });
      const now = new Date().toISOString();
      const privateKey = JSON.stringify(keys.privateKey.export({ format: "jwk" }));
      return [
        {
          sql: `INSERT INTO oauth_applications (id, client_id, client_secret_hash, name, redirect_uris, scopes)
                VALUES ('bench', 'bench', '', 'bench', 'urn:ietf:wg:oauth:2.0:oob', 'read write follow push')`,
        },
        ...people.flatMap(({ id, username, token }) => {
          const email = `${username}@example.com`;
          return [
            {
              sql: `INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt, role)
                    VALUES (?, ?, ?, 1, 0, 0, 'user')`,
              params: [`user-${id}`, username, email],
            },
            {
              sql: `INSERT INTO accounts (id, username, access_email, display_name, public_key_pem, private_key_jwk, auth_user_id, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              params: [
                id,
                username,
                email,
                username,
                publicKey,
                privateKey,
                `user-${id}`,
                now,
                now,
              ],
            },
            {
              sql: `INSERT INTO oauth_access_tokens (id, token_hash, application_id, account_id, scopes)
                    VALUES (?, ?, 'bench', ?, 'read write follow push')`,
              params: [id, createHash("sha256").update(token).digest("hex"), id],
            },
          ];
        }),
      ];
    },
    noise: (rows, people) => {
      const [favouriter, author] = people.slice(-2);
      if (!favouriter || !author) throw new Error("the noise rows need two accounts");
      return noiseSql(rows, author.id, favouriter.id);
    },
  };
};

/**
 * cfwdon at `ref`, from a clone of the `source` checkout under .cache/compare,
 * so a run never touches that checkout's build output or uncommitted work.
 * @param {{ build: boolean, source: string, ref: string }} options
 * @returns {Promise<Server>}
 */
export const cfwdon = async ({ build, source, ref }) => {
  const checkout = path.join(cache, "cfwdon");
  if (build) {
    if (!existsSync(checkout)) run("git", ["clone", "--quiet", source, checkout], root);
    const commit = execFileSync("git", ["-C", source, "rev-parse", `${ref}^{commit}`], {
      encoding: "utf8",
    }).trim();
    run("git", ["fetch", "--quiet", source, commit], checkout);
    run("git", ["checkout", "--quiet", "--detach", commit], checkout);
    run("npm", ["ci", "--no-audit", "--no-fund", "--loglevel=error"], checkout);
    // The profile `cf deploy` builds (cfwdon's scripts/lib/worker_build_profile.mjs).
    run("nix", ["develop", "-c", "worker-build", "--release", "crates/cfwdon-worker"], checkout);
  }
  const module = await import(pathToFileURL(path.join(checkout, "cloudflare.config.ts")).href);
  const { worker } = await module.default({ mode: undefined, isPreview: false });
  const output = path.join(checkout, "crates/cfwdon-worker/build");
  const migrations = path.join(checkout, "migrations");
  const bindings = Object.entries(worker.env).map(([binding, value]) => ({ binding, ...value }));
  const ofType = (/** @type {string} */ type) => bindings.filter((value) => value.type === type);
  const [database] = ofType("d1");
  const consumers = worker.triggers.filter(
    (/** @type {{ type: string }} */ trigger) => trigger.type === "queue",
  );
  return {
    name: "cfwdon",
    version: revision(checkout),
    configFile: wrap(output, {
      name: worker.name,
      compatibility_date: worker.compatibilityDate,
      assets: {
        directory: path.join(checkout, "assets"),
        binding: "ASSETS",
        not_found_handling: worker.assets.notFoundHandling,
        run_worker_first: worker.assets.runWorkerFirst,
      },
      vars: Object.fromEntries(ofType("text").map(({ binding, value }) => [binding, value])),
      d1_databases: [
        {
          binding: database.binding,
          database_name: database.name,
          database_id: database.id,
          migrations_dir: migrations,
        },
      ],
      kv_namespaces: ofType("kv").map(({ binding, id }) => ({ binding, id })),
      r2_buckets: ofType("r2").map(({ binding, name }) => ({ binding, bucket_name: name })),
      queues: {
        producers: ofType("queue").map(({ binding, name }) => ({ binding, queue: name })),
        consumers: consumers.map((/** @type {any} */ consumer) => ({
          queue: consumer.name,
          max_batch_size: consumer.maxBatchSize,
          max_batch_timeout: consumer.maxBatchTimeout,
          max_retries: consumer.maxRetries,
        })),
      },
      durable_objects: {
        bindings: ofType("durable-object").map(({ binding, exportName }) => ({
          name: binding,
          class_name: exportName,
        })),
      },
      migrations: [{ tag: "v1", new_sqlite_classes: Object.keys(worker.exports) }],
    }),
    database: database.name,
    migrations,
    vars: (origin) => ({
      INSTANCE_DOMAIN: new URL(origin).host,
      AUTH0_AUDIENCE: `https://${new URL(origin).host}`,
      RATE_LIMITS,
    }),
    signIn: (people) => [
      {
        sql: `INSERT INTO oauth_apps (id, name, scopes_json, redirect_uris_json, redirect_uri_legacy, client_id, client_secret)
              VALUES (1, 'bench', '["read","write","follow","push"]', '["urn:ietf:wg:oauth:2.0:oob"]',
                      'urn:ietf:wg:oauth:2.0:oob', 'bench', 'bench')`,
      },
      // A plaintext token; the first request with it stores its hash instead.
      ...people.flatMap(({ id, username, token }) => [
        {
          sql: "INSERT INTO accounts (id, username, access_email, display_name) VALUES (?, ?, ?, ?)",
          params: [id, username, `${username}@example.com`, username],
        },
        {
          sql: `INSERT INTO oauth_access_tokens (access_token, oauth_app_id, account_id, scopes_json)
                VALUES (?, 1, ?, '["read","write","follow","push"]')`,
          params: [token, id],
        },
      ]),
    ],
    // cfwdon's own noise rows. They name the scenario's account ids, which are the same here.
    noise: (rows) =>
      readFileSync(path.join(checkout, "scripts/query_count/noise.sql"), "utf8")
        .replace(/^--.*$/gm, "")
        .replaceAll("@N@", String(rows))
        .split(/;\s*$/m)
        .map((sql) => ({ sql: sql.trim() }))
        .filter(({ sql }) => sql !== ""),
  };
};
