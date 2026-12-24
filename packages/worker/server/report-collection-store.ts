import { asc, sql } from "drizzle-orm";
import { inJsonList, qb } from "./db/builder";
import * as t from "./db/schema";
import { d1PrepareTyped } from "./typed-sql";
import { ok, type Result } from "neverthrow";
import { z } from "zod";
import { jsonStringArray, parseRows, type RepositoryError, runD1 } from "./d1";

/** Record the collections a report names. */
export const insertReportCollections = async (
  db: D1Database,
  reportId: string,
  collectionIds: ReadonlyArray<string>,
): Promise<Result<void, RepositoryError>> =>
  collectionIds.length === 0
    ? ok(undefined)
    : runD1(async () => {
        await d1PrepareTyped(
          db,
          sql`INSERT OR IGNORE INTO ${t.reportCollections} (report_id, collection_id)
             SELECT ${reportId}, value FROM json_each(${jsonStringArray(collectionIds)})`,
        ).run();
      });

/** Each report's collection ids, by report id. */
export const reportCollectionIds = async (
  db: D1Database,
  reportIds: ReadonlyArray<string>,
): Promise<Result<ReadonlyMap<string, ReadonlyArray<string>>, RepositoryError>> =>
  reportIds.length === 0
    ? ok(new Map())
    : runD1(async () => {
        const { results } = await d1PrepareTyped(
          db,
          qb
            .select({
              report_id: t.reportCollections.reportId,
              collection_id: t.reportCollections.collectionId,
            })
            .from(t.reportCollections)
            .where(inJsonList(t.reportCollections.reportId, jsonStringArray(reportIds)))
            .orderBy(asc(t.reportCollections.collectionId)),
        ).all();
        const byReport = new Map<string, string[]>();
        for (const row of parseRows(
          z.object({ report_id: z.string(), collection_id: z.string() }),
          results,
        )) {
          byReport.set(row.report_id, [...(byReport.get(row.report_id) ?? []), row.collection_id]);
        }
        return byReport;
      });
