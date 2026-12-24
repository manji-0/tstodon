import { and, asc, desc, eq, gt, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { inJsonList, literal, qb } from "./db/builder";
import * as t from "./db/schema";
import { d1PrepareTyped } from "./typed-sql";
import {
  ImportMode,
  type ImportModeValue,
  ImportRow,
  type ImportRowValue,
  ImportType,
  type ImportTypeValue,
  RowFailure,
  type RowFailureValue,
  type RowOutcomeValue,
} from "@tstodon/domain";
import { err, ok, type Result } from "neverthrow";
import { z } from "zod";
import { nowIso } from "./clock";
import type { ParsedLine } from "./csv-import-file";
import { chunkArray, jsonStringArray, parseRows, type RepositoryError, runD1 } from "./d1";
import { newEntityId } from "./ids";
import { parseJsonText } from "./json-column";

/**
 * Imports kept per account, newest first; older finished ones are deleted
 * when a new one is made.
 */
export const IMPORTS_KEPT = 5;

/**
 * An import still `Queued` after this long lost its job; it stops blocking a
 * new import and is shown as `Failed`.
 */
export const IMPORT_STALE_AFTER_MS = 6 * 60 * 60 * 1000;

/** Rows written per D1 batch while a file is stored. */
const STORE_CHUNK = 100;

/** Where an import is: running its job, done, or stopped because its job was lost. */
export type ImportState = "Queued" | "Finished" | "Failed";

/** Rows of an import by outcome. */
export type ImportCounts = Readonly<{
  pending: number;
  applied: number;
  failed: number;
}>;

export type CsvImport = Readonly<{
  id: string;
  type: ImportTypeValue;
  mode: ImportModeValue;
  state: ImportState;
  createdAt: string;
  counts: ImportCounts;
}>;

const ImportRowSchema = z.object({
  id: z.string(),
  type: z.string(),
  mode: z.string(),
  state: z.union([z.literal("Queued"), z.literal("Finished"), z.literal("Failed")]),
  created_at: z.string(),
});

const OutcomeCountSchema = z.object({ outcome: z.string(), count: z.number() });

const countsFrom = (rows: ReadonlyArray<z.infer<typeof OutcomeCountSchema>>): ImportCounts => {
  const count = (outcome: string): number =>
    rows.find((row) => row.outcome === outcome)?.count ?? 0;
  return { pending: count("Pending"), applied: count("Applied"), failed: count("Failed") };
};

const storedRow = (line: ParsedLine): ReadonlyArray<string | number | null> =>
  line.kind === "Ready"
    ? [line.position, line.input, JSON.stringify(line.row), line.key, "Pending", null]
    : [line.position, line.input, null, "", "Failed", line.failure.kind];

/**
 * Store an import and its lines for `accountId`. `undefined` when the account
 * already has one that is `Queued`: one runs at a time. An import with no
 * line to apply is `Finished` at once.
 */
export const createCsvImport = async (
  db: D1Database,
  input: Readonly<{
    accountId: string;
    type: ImportTypeValue;
    mode: ImportModeValue;
    lines: ReadonlyArray<ParsedLine>;
  }>,
): Promise<Result<Readonly<{ id: string; state: ImportState }> | undefined, RepositoryError>> =>
  runD1(async () => {
    const id = newEntityId();
    const now = nowIso();
    const state: ImportState = input.lines.some((line) => line.kind === "Ready")
      ? "Queued"
      : "Finished";
    await d1PrepareTyped(
      db,
      qb
        .update(t.csvImports)
        .set({ state: "Failed", finishedAt: now })
        .where(
          and(
            eq(t.csvImports.accountId, input.accountId),
            eq(t.csvImports.state, literal("Queued")),
            lt(t.csvImports.createdAt, new Date(Date.now() - IMPORT_STALE_AFTER_MS).toISOString()),
          ),
        ),
    ).run();
    const inserted = await d1PrepareTyped(
      db,
      sql`INSERT INTO ${t.csvImports} (id, account_id, type, mode, state, created_at, finished_at)
         SELECT ${id}, ${input.accountId}, ${input.type.kind}, ${input.mode.kind}, ${state}, ${now}, ${state === "Finished" ? now : null}
         WHERE NOT EXISTS (
           SELECT 1 FROM ${t.csvImports} WHERE account_id = ${input.accountId} AND state = 'Queued'
         )`,
    ).run();
    if (inserted.meta.changes === 0) {
      return undefined;
    }
    try {
      for (const chunk of chunkArray(input.lines, STORE_CHUNK)) {
        await db.batch(
          chunk.map((line) => {
            const values = [id, ...storedRow(line)].map((value) => sql`${value}`);
            return d1PrepareTyped(
              db,
              sql`INSERT INTO csv_import_rows (import_id, position, input, row_json, key, outcome, reason)
                 VALUES (${sql.join(values, sql`, `)})`,
            );
          }),
        );
      }
    } catch (error) {
      // A half-stored import must not stay `Queued`: nothing would run it and it would block the next upload.
      await d1PrepareTyped(db, qb.delete(t.csvImports).where(eq(t.csvImports.id, id))).run();
      throw error;
    }
    await d1PrepareTyped(
      db,
      qb.delete(t.csvImports).where(
        and(
          eq(t.csvImports.accountId, input.accountId),
          eq(t.csvImports.state, literal("Finished")),
          sql`${t.csvImports.id} NOT IN (
           SELECT id FROM csv_imports WHERE account_id = ${input.accountId} ORDER BY id DESC LIMIT ${IMPORTS_KEPT}
         )`,
        ),
      ),
    ).run();
    return { id, state };
  });

/** A `Queued` import older than {@link IMPORT_STALE_AFTER_MS} lost its job: it reads as `Failed`. */
const staleAsFailed = (row: z.infer<typeof ImportRowSchema>): ImportState =>
  row.state === "Queued" && Date.parse(row.created_at) < Date.now() - IMPORT_STALE_AFTER_MS
    ? "Failed"
    : row.state;

const withCounts = async (
  db: D1Database,
  rows: ReadonlyArray<z.infer<typeof ImportRowSchema>>,
): Promise<ReadonlyArray<CsvImport>> => {
  if (rows.length === 0) {
    return [];
  }
  const counted = await d1PrepareTyped(
    db,
    qb
      .select({
        import_id: t.csvImportRows.importId,
        outcome: t.csvImportRows.outcome,
        count: sql`COUNT(*)`.as("count"),
      })
      .from(t.csvImportRows)
      .where(inJsonList(t.csvImportRows.importId, jsonStringArray(rows.map((row) => row.id))))
      .groupBy(t.csvImportRows.importId, t.csvImportRows.outcome),
  ).all();
  const counts = parseRows(OutcomeCountSchema.extend({ import_id: z.string() }), counted.results);
  return rows.flatMap((row) => {
    const type = ImportType.parse({ kind: row.type });
    const mode = ImportMode.parse({ kind: row.mode });
    return type.isOk() && mode.isOk()
      ? [
          {
            id: row.id,
            type: type.value,
            mode: mode.value,
            state: staleAsFailed(row),
            createdAt: row.created_at,
            counts: countsFrom(counts.filter((count) => count.import_id === row.id)),
          },
        ]
      : [];
  });
};

/** The account's imports, newest first. */
export const listCsvImports = async (
  db: D1Database,
  accountId: string,
): Promise<Result<ReadonlyArray<CsvImport>, RepositoryError>> =>
  runD1(async () => {
    const rows = await d1PrepareTyped(
      db,
      qb
        .select({
          id: t.csvImports.id,
          type: t.csvImports.type,
          mode: t.csvImports.mode,
          state: t.csvImports.state,
          created_at: t.csvImports.createdAt,
        })
        .from(t.csvImports)
        .where(eq(t.csvImports.accountId, accountId))
        .orderBy(desc(t.csvImports.id))
        .limit(IMPORTS_KEPT),
    ).all();
    return withCounts(db, parseRows(ImportRowSchema, rows.results));
  });

/** One of the account's imports; another account's import is `undefined`. */
export const findCsvImport = async (
  db: D1Database,
  accountId: string,
  importId: string,
): Promise<Result<CsvImport | undefined, RepositoryError>> =>
  runD1(async () => {
    const rows = await d1PrepareTyped(
      db,
      qb
        .select({
          id: t.csvImports.id,
          type: t.csvImports.type,
          mode: t.csvImports.mode,
          state: t.csvImports.state,
          created_at: t.csvImports.createdAt,
        })
        .from(t.csvImports)
        .where(and(eq(t.csvImports.id, importId), eq(t.csvImports.accountId, accountId))),
    ).all();
    return (await withCounts(db, parseRows(ImportRowSchema, rows.results)))[0];
  });

/** The import and the account it belongs to, for the queue job (which has the id alone). */
export const findCsvImportOwner = async (
  db: D1Database,
  importId: string,
): Promise<
  Result<
    Readonly<{ accountId: string; type: ImportTypeValue; mode: ImportModeValue }> | undefined,
    RepositoryError
  >
> =>
  runD1(async () => {
    const rows = await d1PrepareTyped(
      db,
      qb
        .select({
          account_id: t.csvImports.accountId,
          type: t.csvImports.type,
          mode: t.csvImports.mode,
        })
        .from(t.csvImports)
        .where(and(eq(t.csvImports.id, importId), eq(t.csvImports.state, literal("Queued")))),
    ).all();
    const row = parseRows(
      z.object({ account_id: z.string(), type: z.string(), mode: z.string() }),
      rows.results,
    )[0];
    const type = ImportType.parse({ kind: row?.type });
    const mode = ImportMode.parse({ kind: row?.mode });
    return row && type.isOk() && mode.isOk()
      ? { accountId: row.account_id, type: type.value, mode: mode.value }
      : undefined;
  });

export type PendingRow = Readonly<{ position: number; row: ImportRowValue }>;

/** Up to `limit` pending rows of the import after `afterPosition`, in file order. */
export const listPendingRows = async (
  db: D1Database,
  importId: string,
  afterPosition: number,
  limit: number,
): Promise<Result<ReadonlyArray<PendingRow>, RepositoryError>> =>
  runD1(async () => {
    const rows = await d1PrepareTyped(
      db,
      qb
        .select({ position: t.csvImportRows.position, row_json: t.csvImportRows.rowJson })
        .from(t.csvImportRows)
        .where(
          and(
            eq(t.csvImportRows.importId, importId),
            gt(t.csvImportRows.position, afterPosition),
            eq(t.csvImportRows.outcome, literal("Pending")),
          ),
        )
        .orderBy(asc(t.csvImportRows.position))
        .limit(limit),
    ).all();
    return parseRows(
      z.object({ position: z.number(), row_json: z.string() }),
      rows.results,
    ).flatMap((row) => {
      const parsed = ImportRow.parse(parseJsonText(row.row_json).unwrapOr(undefined));
      return parsed.isOk() ? [{ position: row.position, row: parsed.value }] : [];
    });
  });

export type FailedRow = Readonly<{ position: number; input: string; failure: RowFailureValue }>;

/** The first `limit` failed rows of the import, in file order. */
export const listFailedRows = async (
  db: D1Database,
  importId: string,
  limit: number,
): Promise<Result<ReadonlyArray<FailedRow>, RepositoryError>> =>
  runD1(async () => {
    const rows = await d1PrepareTyped(
      db,
      qb
        .select({
          position: t.csvImportRows.position,
          input: t.csvImportRows.input,
          reason: t.csvImportRows.reason,
        })
        .from(t.csvImportRows)
        .where(
          and(
            eq(t.csvImportRows.importId, importId),
            eq(t.csvImportRows.outcome, literal("Failed")),
          ),
        )
        .orderBy(asc(t.csvImportRows.position))
        .limit(limit),
    ).all();
    return parseRows(
      z.object({ position: z.number(), input: z.string(), reason: z.string() }),
      rows.results,
    ).flatMap((row) => {
      const failure = RowFailure.parse({ kind: row.reason });
      return failure.isOk()
        ? [{ position: row.position, input: row.input, failure: failure.value }]
        : [];
    });
  });

/**
 * Record what happened to one row, and the account it resolved to when it
 * did (see `csv_import_rows.resolved`).
 */
export const recordRowOutcome = async (
  db: D1Database,
  importId: string,
  position: number,
  outcome: Exclude<RowOutcomeValue, { kind: "Pending" }>,
  resolved: string | undefined,
): Promise<Result<void, RepositoryError>> =>
  runD1(async () => {
    await d1PrepareTyped(
      db,
      qb
        .update(t.csvImportRows)
        .set({
          outcome: outcome.kind,
          reason: outcome.kind === "Failed" ? outcome.failure.kind : null,
          resolved: resolved ?? null,
        })
        .where(and(eq(t.csvImportRows.importId, importId), eq(t.csvImportRows.position, position))),
    ).run();
  });

/** Drop an import and its rows (its job could not be queued). */
export const deleteCsvImport = async (
  db: D1Database,
  importId: string,
): Promise<Result<void, RepositoryError>> =>
  runD1(async () => {
    await d1PrepareTyped(db, qb.delete(t.csvImports).where(eq(t.csvImports.id, importId))).run();
  });

export const finishCsvImport = async (
  db: D1Database,
  importId: string,
): Promise<Result<void, RepositoryError>> =>
  runD1(async () => {
    await d1PrepareTyped(
      db,
      qb
        .update(t.csvImports)
        .set({ state: "Finished", finishedAt: nowIso() })
        .where(eq(t.csvImports.id, importId)),
    ).run();
  });

/** Mark an import whose job the queue gave up on; one already finished stays so. */
export const failCsvImport = async (
  db: D1Database,
  importId: string,
): Promise<Result<void, RepositoryError>> =>
  runD1(async () => {
    await d1PrepareTyped(
      db,
      qb
        .update(t.csvImports)
        .set({ state: "Failed", finishedAt: nowIso() })
        .where(and(eq(t.csvImports.id, importId), eq(t.csvImports.state, literal("Queued")))),
    ).run();
  });

/** What a file row says about the entries it may name. */
export type NamingRow = Readonly<{ key: string; resolved: string | null }>;

/**
 * The rows of the import's file that may name one of `entries`: by the
 * account the row resolved to, or, for a row that resolved to none, by its
 * key (the handle text).
 */
export const rowsNaming = async (
  db: D1Database,
  importId: string,
  entries: ReadonlyArray<Readonly<{ key: string; resolved: string }>>,
): Promise<Result<ReadonlyArray<NamingRow>, RepositoryError>> => {
  if (entries.length === 0) {
    return ok([]);
  }
  return runD1(async () => {
    const rows = await d1PrepareTyped(
      db,
      qb
        .selectDistinct({ key: t.csvImportRows.key, resolved: t.csvImportRows.resolved })
        .from(t.csvImportRows)
        .where(
          and(
            eq(t.csvImportRows.importId, importId),
            or(
              and(
                isNull(t.csvImportRows.resolved),
                inJsonList(t.csvImportRows.key, jsonStringArray(entries.map((entry) => entry.key))),
              ),
              inJsonList(
                t.csvImportRows.resolved,
                jsonStringArray(entries.map((entry) => entry.resolved)),
              ),
            ),
          ),
        ),
    ).all();
    return parseRows(z.object({ key: z.string(), resolved: z.string().nullable() }), rows.results);
  });
};

/** The titles of the lists a lists import names. */
export const listTitlesInFile = async (
  db: D1Database,
  importId: string,
): Promise<Result<ReadonlySet<string>, RepositoryError>> => {
  const found = await runD1(async () => {
    const rows = await d1PrepareTyped(
      db,
      qb
        .selectDistinct({
          title: sql`json_extract(${t.csvImportRows.rowJson}, '$.listTitle')`.as("title"),
        })
        .from(t.csvImportRows)
        .where(and(eq(t.csvImportRows.importId, importId), isNotNull(t.csvImportRows.rowJson))),
    ).all();
    return parseRows(z.object({ title: z.string() }), rows.results).map((row) => row.title);
  });
  return found.isErr() ? err(found.error) : ok(new Set(found.value));
};
