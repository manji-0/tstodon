import { D1_BATCH_CHUNK_SIZE } from "./d1";

/**
 * Concurrent reads as one D1 call. A page renders from about twenty reads
 * started together (`Promise.all`), and each D1 call costs a request of its
 * own although one database runs them one after another. Through
 * {@link readBatching}, the reads started at the same moment go out as one
 * `db.batch`, so the stores keep one function per read.
 */

type PendingRead = Readonly<{
  statement: D1PreparedStatement;
  resolve: (result: Promise<D1Result> | D1Result) => void;
}>;

/** A statement that only reads. One that writes is never put off or repeated. */
const isRead = (sql: string): boolean =>
  /^\s*SELECT\b/i.test(sql) ||
  (/^\s*WITH\b/i.test(sql) && !/\b(?:INSERT|UPDATE|DELETE|REPLACE)\b/i.test(sql));

/** Send `reads` as one batch. When it fails, each runs alone, so one that fails fails alone. */
const send = async (db: D1Database, reads: ReadonlyArray<PendingRead>): Promise<void> => {
  const [only] = reads;
  if (only !== undefined && reads.length === 1) {
    only.resolve(only.statement.all());
    return;
  }
  const results = await db.batch(reads.map((read) => read.statement)).catch(() => undefined);
  for (const [index, read] of reads.entries()) {
    read.resolve(results?.[index] ?? read.statement.all());
  }
};

/** What `target` holds under `key`, a method bound to it. */
const passedThrough = (target: object, key: string | symbol): unknown => {
  const value: unknown = Reflect.get(target, key);
  return typeof value === "function"
    ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
    : value;
};

/** `db`, with the `all` reads started in the same turn sent as one batch. */
const batchingReads = (db: D1Database): D1Database => {
  let pending: PendingRead[] = [];
  const flush = async (): Promise<void> => {
    // A store may await a step or two before its read: let those join.
    for (let turn = 0; turn < 4; turn += 1) {
      await Promise.resolve();
    }
    const reads = pending;
    pending = [];
    for (let start = 0; start < reads.length; start += D1_BATCH_CHUNK_SIZE) {
      void send(db, reads.slice(start, start + D1_BATCH_CHUNK_SIZE));
    }
  };
  const read = (statement: D1PreparedStatement): Promise<D1Result> =>
    new Promise((resolve) => {
      pending.push({ statement, resolve });
      if (pending.length === 1) {
        void flush();
      }
    });
  const batchable = (statement: D1PreparedStatement, sql: string): D1PreparedStatement =>
    new Proxy(statement, {
      get: (target, key) => {
        if (key === "bind") {
          return (...values: unknown[]) => batchable(target.bind(...values), sql);
        }
        if (key === "all") {
          return () => read(target);
        }
        return passedThrough(target, key);
      },
    });
  return new Proxy(db, {
    get: (target, key) => {
      if (key === "prepare") {
        return (sql: string) => {
          const statement = target.prepare(sql);
          return isRead(sql) ? batchable(statement, sql) : statement;
        };
      }
      return passedThrough(target, key);
    },
  });
};

const underlying = new WeakMap<D1Database, D1Database>();

/** The database binding behind `db`, which an isolate-wide cache compares: `db` itself unless it batches. */
export const databaseBinding = (db: D1Database): D1Database => underlying.get(db) ?? db;

/**
 * `env` for one request, with a `DB` whose concurrent reads go out as one
 * batch. Never shared between requests: a request may not wait on another's
 * I/O.
 */
export const readBatching = (env: Env): Env => {
  const db = batchingReads(env.DB);
  underlying.set(db, databaseBinding(env.DB));
  return { ...env, DB: db };
};
