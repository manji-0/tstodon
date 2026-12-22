// The Worker entry `pnpm bench:compare` runs in front of each server. It is
// copied beside the built Worker, so both servers are metered by this one
// file. It counts what a request costs on D1 and the bindings:
//
//   GET  /__meter  the counts since the last call ({ atResponse, total, busy }), then clears them
//   POST /__sql    runs a JSON array of { sql, params } in one D1 batch
//
// `atResponse` is what ran before the last response was returned; `total`
// adds the work after it (`waitUntil`, queue consumers in this isolate).
// `BENCH_D1_RTT_MS` delays every D1 call by that much, as a round trip to a
// deployed D1 would; local D1 has none.
// @ts-expect-error -- resolves beside the built Worker, not here
import Base from "./index.js";
// @ts-expect-error -- the Durable Object and Workflow classes of the built Worker
export * from "./index.js";

/** @type {any} */
const BuiltWorker = Base;

const emptyTally = () => ({
  statements: 0,
  rounds: 0,
  rowsRead: 0,
  rowsWritten: 0,
  doRequests: 0,
  queueMessages: 0,
  /** @type {string[]} */
  sql: [],
});

let tally = emptyTally();
/** @type {ReturnType<typeof emptyTally> | undefined} */
let atResponse;
let inFlight = 0;
let requests = 0;
let roundTripMs = 0;
let requestStartedAt = 0;

/** @param {any} statement */
const sqlOf = (statement) =>
  String(statement?.statement ?? "?")
    .replace(/\s+/g, " ")
    .trim();

/** @param {any} result */
const countRows = (result) => {
  tally.rowsRead += result?.meta?.rows_read ?? 0;
  tally.rowsWritten += result?.meta?.rows_written ?? 0;
};

/**
 * One D1 call of `statements`. It starts a round when no other call is in flight.
 * @template T
 * @param {any[]} statements
 * @param {() => Promise<T>} work
 */
const track = async (statements, work) => {
  const start = inFlight === 0 ? "+" : " ";
  if (inFlight === 0) tally.rounds += 1;
  inFlight += 1;
  tally.statements += statements.length;
  // The lines this call adds, completed with its span once it ends.
  const { sql } = tally;
  const first = sql.length;
  const startedAt = Date.now() - requestStartedAt;
  const lines = (/** @type {string} */ span) =>
    statements.map(
      (statement, index) => `${index === 0 ? start : "|"} ${span} ${sqlOf(statement)}`,
    );
  sql.push(...lines(`${startedAt}-`));
  try {
    if (roundTripMs > 0) await new Promise((resolve) => setTimeout(resolve, roundTripMs));
    return await work();
  } finally {
    inFlight -= 1;
    sql.splice(first, statements.length, ...lines(`${startedAt}-${Date.now() - requestStartedAt}`));
  }
};

/** @param {any} db */
const patchD1 = (db) => {
  const statementProto = Object.getPrototypeOf(db.prepare("SELECT 1"));
  const { all, run, raw } = statementProto;
  for (const [name, original] of Object.entries({ all, run })) {
    statementProto[name] = function () {
      return track([this], async () => {
        const result = await original.call(this);
        countRows(result);
        return result;
      });
    };
  }
  // `first` hides `meta`, so read it through `all`.
  statementProto.first = function (/** @type {string | undefined} */ column) {
    return track([this], async () => {
      const result = await all.call(this);
      countRows(result);
      const row = result.results[0];
      if (row === undefined) return null;
      return column === undefined ? row : row[column];
    });
  };
  // `raw` reports no rows; its statement and round still count.
  statementProto.raw = function (/** @type {any[]} */ ...args) {
    return track([this], () => raw.apply(this, args));
  };
  const dbProto = Object.getPrototypeOf(db);
  const { batch } = dbProto;
  dbProto.batch = function (/** @type {any[]} */ statements) {
    return track(statements, async () => {
      const results = await batch.call(this, statements);
      results.forEach(countRows);
      return results;
    });
  };
};

/** @param {any} env */
const patchBindings = (env) => {
  for (const namespace of [env.STREAM_HUB, env.RATE_LIMIT_COUNTER]) {
    const proto = Object.getPrototypeOf(namespace);
    if (proto.benchPatched) continue;
    proto.benchPatched = true;
    for (const method of ["get", "getByName"]) {
      const original = proto[method];
      proto[method] = function (/** @type {any[]} */ ...args) {
        return new Proxy(original.apply(this, args), {
          get(target, key) {
            const value = Reflect.get(target, key);
            if (typeof value !== "function" || typeof key === "symbol" || key === "then") {
              return value;
            }
            return (/** @type {any[]} */ ...callArgs) => {
              tally.doRequests += 1;
              return Reflect.apply(value, target, callArgs);
            };
          },
        });
      };
    }
  }
  const queue = Object.getPrototypeOf(env.OUTBOX_PROCESS_QUEUE);
  const { send, sendBatch } = queue;
  queue.send = function (/** @type {any[]} */ ...args) {
    tally.queueMessages += 1;
    return send.apply(this, args);
  };
  queue.sendBatch = function (/** @type {any} */ messages, /** @type {any[]} */ ...rest) {
    const list = [...messages];
    tally.queueMessages += list.length;
    return sendBatch.call(this, list, ...rest);
  };
};

let patched = false;

export default class extends BuiltWorker {
  /** @param {Request} request */
  async fetch(request) {
    const { pathname } = new URL(request.url);
    if (pathname === "/__sql") {
      /** @type {{ sql: string, params?: unknown[] }[]} */
      const statements = JSON.parse(await request.text());
      const { DB } = this.env;
      await DB.batch(
        statements.map(({ sql, params }) => {
          const statement = DB.prepare(sql);
          return params ? statement.bind(...params) : statement;
        }),
      );
      return new Response("ok");
    }
    if (!patched) {
      patched = true;
      roundTripMs = Number(this.env.BENCH_D1_RTT_MS ?? "0");
      patchD1(this.env.DB);
      patchBindings(this.env);
    }
    if (pathname === "/__meter") {
      const report = { total: tally, atResponse, busy: inFlight > 0 || requests > 0 };
      tally = emptyTally();
      atResponse = undefined;
      return Response.json(report);
    }
    requests += 1;
    requestStartedAt = Date.now();
    try {
      const response = await super.fetch(request);
      atResponse = { ...tally, sql: [...tally.sql] };
      return response;
    } finally {
      requests -= 1;
    }
  }
}
