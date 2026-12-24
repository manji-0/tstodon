import { is, Param, Placeholder, SQL, sql, type Column, type Query } from "drizzle-orm";
import { SQLiteSyncDialect } from "drizzle-orm/sqlite-core";
import { drizzle } from "drizzle-orm/sqlite-proxy";

/**
 * Drizzle's query builder with no database behind it: `db/queries` builds
 * statements and `typed-sql.ts` runs them on D1. Drizzle's own D1 driver
 * reads with `.raw()`, which `read-batching.ts` does not see, so each read of
 * a page would cost a D1 call of its own.
 */
export const qb = drizzle(() => {
  throw new Error("statements run through typed-sql.ts");
});

const dialect = new SQLiteSyncDialect();

/** A statement `db/queries` built: the builder's, or a `sql` template. */
export type Statement = SQL | Readonly<{ toSQL: () => Query }>;

export const compileStatement = (statement: Statement): Query =>
  is(statement, SQL) ? dialect.sqlToQuery(statement) : statement.toSQL();

/** The value of a compiled parameter for one call's `args`. */
const boundValue = (param: unknown, args: ReadonlyArray<unknown>): unknown => {
  if (is(param, Placeholder)) {
    return args[Number(param.name)];
  }
  return is(param, Param) && is(param.value, Placeholder)
    ? param.encoder.mapToDriverValue(args[Number(param.value.name)])
    : param;
};

/**
 * A statement whose SQL is the same whatever its arguments: `build` runs once
 * an isolate, on placeholders, and each call only binds its values. Building
 * and compiling one takes Drizzle 10 to 20 µs, and a page runs about thirty.
 * `build` sees no values, so a statement whose SQL depends on one is a plain
 * function instead.
 */
export const statement = <Args extends ReadonlyArray<string | number | null>>(
  build: (...args: Placeholder[]) => Statement,
): ((...args: Args) => Statement) => {
  let compiled: Query | undefined;
  return (...args) => ({
    toSQL: () => {
      compiled ??= compileStatement(
        build(
          ...Array.from({ length: build.length }, (_, index) => sql.placeholder(String(index))),
        ),
      );
      return {
        sql: compiled.sql,
        params: compiled.params.map((param) => boundValue(param, args)),
      };
    },
  });
};

/**
 * A constant of a condition, written into the SQL. A bound one
 * (`eq(column, "Accepted")`) keeps SQLite from using a partial index whose
 * `WHERE` names the constant. Never for a value from outside the code.
 */
export const literal = (value: string | number): SQL =>
  sql.raw(typeof value === "number" ? String(value) : `'${value.replaceAll("'", "''")}'`);

/** The strings of a JSON array as rows, for `IN`: one bound parameter for any length. */
export const jsonValues = (json: string | Placeholder): SQL =>
  sql`(SELECT value FROM json_each(${json}))`;

/**
 * `column IN` a JSON array, one bound parameter for any length. Drizzle's
 * `inArray` binds one per element, and D1 refuses more than 100.
 */
export const inJsonList = (column: Column, json: string | Placeholder): SQL =>
  sql`${column} IN ${jsonValues(json)}`;

/** {@link inJsonList}, negated. */
export const notInJsonList = (column: Column, json: string | Placeholder): SQL =>
  sql`${column} NOT IN ${jsonValues(json)}`;
