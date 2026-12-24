import { compileStatement, type Statement } from "./db/builder";
import { parseRows, runD1Batch, runD1BatchChunked, type RepositoryError } from "./d1";
import type { Result } from "neverthrow";
import { z } from "zod";

/** The D1 statement for a Drizzle one, with its values bound. */
export const d1PrepareTyped = (db: D1Database, statement: Statement): D1PreparedStatement => {
  const { sql, params } = compileStatement(statement);
  return db.prepare(sql).bind(...params);
};

/** A row whose columns the caller does not read: it only counts or awaits the rows. */
export const CountedRow = z.object({});

/**
 * Run a SELECT / RETURNING statement on D1 and parse its rows with `schema`.
 * Drizzle's row types are not checked against what D1 returns, so rows are
 * parsed here, once. A row that does not match is left out, as
 * {@link parseRows} does.
 */
export const queryTyped = async <Row>(
  db: D1Database,
  statement: Statement,
  schema: z.ZodType<Row>,
): Promise<Row[]> => {
  const { results } = await d1PrepareTyped(db, statement).all();
  return parseRows(schema, results);
};

/** Run a write through D1 (no result rows required). */
export const runTyped = async (db: D1Database, statement: Statement): Promise<D1Result> =>
  d1PrepareTyped(db, statement).run();

/** Run many statements in one D1 batch (transactional round-trip). */
export const runTypedBatch = (
  db: D1Database,
  statements: ReadonlyArray<Statement>,
): Promise<Result<D1Result[], RepositoryError>> =>
  runD1Batch(
    db,
    statements.map((statement) => d1PrepareTyped(db, statement)),
  );

/** Chunked variant of {@link runTypedBatch} for large homogeneous write sets. */
export const runTypedBatchChunked = (
  db: D1Database,
  statements: ReadonlyArray<Statement>,
  chunkSize?: number,
): Promise<Result<D1Result[], RepositoryError>> =>
  runD1BatchChunked(
    db,
    statements.map((statement) => d1PrepareTyped(db, statement)),
    chunkSize,
  );
