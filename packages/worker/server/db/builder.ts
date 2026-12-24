import { is, SQL, sql, type Column, type Query } from "drizzle-orm";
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

/**
 * A constant of a condition, written into the SQL. A bound one
 * (`eq(column, "Accepted")`) keeps SQLite from using a partial index whose
 * `WHERE` names the constant. Never for a value from outside the code.
 */
export const literal = (value: string | number): SQL =>
  sql.raw(typeof value === "number" ? String(value) : `'${value.replaceAll("'", "''")}'`);

/** The strings of a JSON array as rows, for `IN`: one bound parameter for any length. */
export const jsonValues = (json: string): SQL => sql`(SELECT value FROM json_each(${json}))`;

/**
 * `column IN` a JSON array, one bound parameter for any length. Drizzle's
 * `inArray` binds one per element, and D1 refuses more than 100.
 */
export const inJsonList = (column: Column, json: string): SQL =>
  sql`${column} IN ${jsonValues(json)}`;

/** {@link inJsonList}, negated. */
export const notInJsonList = (column: Column, json: string): SQL =>
  sql`${column} NOT IN ${jsonValues(json)}`;
