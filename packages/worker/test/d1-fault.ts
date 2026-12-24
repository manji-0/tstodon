import { env } from "cloudflare:test";
import { plainSql } from "./sql-text";

/**
 * Every D1 statement that `fails` picks (by its {@link plainSql} and bound values)
 * rejects as a D1 error while `run` runs, alone (`first`, `all`, `raw`,
 * `run`) or with the batch it is in; other statements go through. Throws when
 * it picked none: the test would then pass without the failure it is about.
 */
export const failingStatements = async <T>(
  fails: (sql: string, params: ReadonlyArray<unknown>) => boolean,
  run: () => Promise<T>,
): Promise<T> => {
  const prototype: object = Object.getPrototypeOf(env.DB.prepare("SELECT 1"));
  const originals = new Map(
    ["first", "all", "raw", "run"].map((name) => [name, Reflect.get(prototype, name)]),
  );
  let injected = false;
  const picked = (statement: object): boolean => {
    const sql: unknown = Reflect.get(statement, "statement");
    const params: unknown = Reflect.get(statement, "params");
    const fault = typeof sql === "string" && Array.isArray(params) && fails(plainSql(sql), params);
    injected ||= fault;
    return fault;
  };
  for (const [name, original] of originals) {
    Reflect.set(prototype, name, function (this: object, ...args: unknown[]) {
      return picked(this)
        ? Promise.reject(new Error("D1_ERROR: injected"))
        : Reflect.apply(original, this, args);
    });
  }
  // On the prototype: the Worker's requests hold their own `DB` object.
  const database: object = Object.getPrototypeOf(env.DB);
  const batch: unknown = Reflect.get(database, "batch");
  if (typeof batch !== "function") {
    throw new Error("D1 has no batch");
  }
  Reflect.set(database, "batch", function (this: object, statements: D1PreparedStatement[]) {
    return statements.some(picked)
      ? Promise.reject(new Error("D1_ERROR: injected"))
      : Reflect.apply(batch, this, [statements]);
  });
  try {
    const result = await run();
    if (!injected) {
      throw new Error("no statement matched the fault");
    }
    return result;
  } finally {
    Reflect.set(database, "batch", batch);
    for (const [name, original] of originals) {
      Reflect.set(prototype, name, original);
    }
  }
};

/** {@link failingStatements} of `SELECT`s only. */
export const failingReads = <T>(
  fails: (sql: string, params: ReadonlyArray<unknown>) => boolean,
  run: () => Promise<T>,
): Promise<T> =>
  failingStatements((sql, params) => /^\s*SELECT\b/i.test(sql) && fails(sql, params), run);

/**
 * {@link failingReads} of `status_quotes`: those that bind a value containing
 * `id`, or every one when `id` is `undefined`.
 */
export const failingQuoteReads = <T>(id: string | undefined, run: () => Promise<T>): Promise<T> =>
  failingReads(
    (sql, params) =>
      sql.includes("status_quotes") &&
      (id === undefined || params.some((param) => typeof param === "string" && param.includes(id))),
    run,
  );

/**
 * Run `before` just before the first single D1 `run` whose SQL `matches`,
 * while `run` runs: another request acting between a read and the write
 * that relies on it.
 */
export const beforeStatement = async <T>(
  matches: (sql: string) => boolean,
  before: () => Promise<unknown>,
  run: () => Promise<T>,
): Promise<T> => {
  const prototype: object = Object.getPrototypeOf(env.DB.prepare("SELECT 1"));
  const original: unknown = Reflect.get(prototype, "run");
  if (typeof original !== "function") {
    throw new Error("D1 statements have no run");
  }
  let pending = true;
  Reflect.set(prototype, "run", async function (this: object, ...args: unknown[]) {
    const sql: unknown = Reflect.get(this, "statement");
    if (pending && typeof sql === "string" && matches(plainSql(sql))) {
      pending = false;
      await before();
    }
    return Reflect.apply(original, this, args);
  });
  try {
    const result = await run();
    if (pending) {
      throw new Error("no statement matched");
    }
    return result;
  } finally {
    Reflect.set(prototype, "run", original);
  }
};

/**
 * Run `before` just before the first `env.DB` batch whose statements
 * `matches` picks, while `run` runs: what another request does between a
 * read and the batch that acts on it.
 */
export const beforeBatch = async <T>(
  matches: (sql: string) => boolean,
  before: () => Promise<unknown>,
  run: () => Promise<T>,
): Promise<T> => {
  const original = env.DB.batch;
  let pending = true;
  Reflect.set(env.DB, "batch", async (statements: D1PreparedStatement[]): Promise<D1Result[]> => {
    const picked = statements.some((statement) => {
      const sql: unknown = Reflect.get(statement, "statement");
      return typeof sql === "string" && matches(plainSql(sql));
    });
    if (pending && picked) {
      pending = false;
      await before();
    }
    return original.call(env.DB, statements);
  });
  try {
    const result = await run();
    if (pending) {
      throw new Error("no batch matched");
    }
    return result;
  } finally {
    // The method is the prototype's: leave none on `DB` to shadow it.
    Reflect.deleteProperty(env.DB, "batch");
  }
};
