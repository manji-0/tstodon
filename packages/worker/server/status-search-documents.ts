import { and, eq, sql } from "drizzle-orm";
import { jsonValues, literal, qb } from "./db/builder";
import * as t from "./db/schema";
import { d1PrepareTyped } from "./typed-sql";
import type { Result } from "neverthrow";
import { z } from "zod";
import { parseRows, type RepositoryError, runD1 } from "./d1";
import { htmlToText } from "./html";

/**
 * The statements that write a remote note's search document, run in the
 * batch that writes the note: its content as plain text, which the index's
 * triggers cannot compute from HTML. The insert is ignored when another note
 * holds the integer id.
 */
export const remoteSearchDocumentStatements = (
  db: D1Database,
  status: Readonly<{ id: string; contentHtml: string }>,
): D1PreparedStatement[] => {
  const text = htmlToText(status.contentHtml);
  return [
    d1PrepareTyped(
      db,
      qb
        .update(t.statusSearchDocuments)
        .set({ contentText: text })
        .where(eq(t.statusSearchDocuments.remoteStatusId, status.id)),
    ),
    d1PrepareTyped(
      db,
      sql`INSERT OR IGNORE INTO ${t.statusSearchDocuments} (id, remote_status_id, content_text)
         SELECT CAST(id AS INTEGER), id, ${text} FROM ${t.remoteStatuses} WHERE id = ${status.id}`,
    ),
  ];
};

const RemoteContentRow = z.object({
  id: z.string(),
  content_html: z.string(),
  indexed: z.number(),
});

/** Remote notes the backfill reads a page at a time. */
export const STATUS_SEARCH_BACKFILL_PAGE = 100;

/** The cursor of a finished backfill: it sorts after every status id. */
const BACKFILL_DONE = "~";

/**
 * Index a page of the remote notes cached before the index existed, walking
 * `remote_statuses` by id from the `status_search` cursor. A note indexed
 * since (by its write) is left as it is. A short page ends the walk: notes
 * stored after it are indexed by their writes. `chained` when the page was
 * full.
 */
export const backfillRemoteSearchDocuments = async (
  db: D1Database,
  pageSize: number = STATUS_SEARCH_BACKFILL_PAGE,
): Promise<Result<Readonly<{ scanned: number; chained: boolean }>, RepositoryError>> =>
  runD1(async () => {
    const cursor = z.object({ after_id: z.string() }).safeParse(
      await d1PrepareTyped(
        db,
        qb
          .select({ after_id: t.backfillCursors.afterId })
          .from(t.backfillCursors)
          .where(eq(t.backfillCursors.name, literal("status_search"))),
      ).first(),
    );
    if (!cursor.success || cursor.data.after_id === BACKFILL_DONE) {
      return { scanned: 0, chained: false };
    }
    const { results } = await d1PrepareTyped(
      db,
      sql`SELECT r.id, r.content_html, EXISTS (
           SELECT 1 FROM ${t.statusSearchDocuments} d WHERE d.remote_status_id = r.id
         ) AS indexed
         FROM ${t.remoteStatuses} r WHERE r.id > ${cursor.data.after_id} ORDER BY r.id LIMIT ${pageSize}`,
    ).all();
    const rows = parseRows(RemoteContentRow, results);
    const chained = rows.length === pageSize;
    await db.batch([
      ...rows
        .filter((row) => row.indexed === 0)
        .flatMap((row) =>
          remoteSearchDocumentStatements(db, { id: row.id, contentHtml: row.content_html }),
        ),
      d1PrepareTyped(
        db,
        qb
          .update(t.backfillCursors)
          .set({ afterId: chained ? (rows.at(-1)?.id ?? BACKFILL_DONE) : BACKFILL_DONE })
          .where(
            and(
              eq(t.backfillCursors.name, literal("status_search")),
              eq(t.backfillCursors.afterId, cursor.data.after_id),
            ),
          ),
      ),
    ]);
    return { scanned: rows.length, chained };
  });

const StaleAuthorRow = z.object({
  kind: z.literal(["Local", "Remote"]),
  author: z.string(),
  after_id: z.string(),
  generation: z.number(),
});

/**
 * Write again a page of the index rows of an author whose `indexable`
 * changed (`status_search_stale_authors`, migration 0015): its public notes
 * from the author's cursor, by id. A full page moves the cursor; a short one
 * ends the author's walk. Either write is dropped when the flag changed again
 * meanwhile, which restarted the walk. `scanned` is 0 when no author waits;
 * `chained` when one did, as another may wait too.
 */
export const reindexStaleAuthors = async (
  db: D1Database,
  pageSize: number = STATUS_SEARCH_BACKFILL_PAGE,
): Promise<Result<Readonly<{ scanned: number; chained: boolean }>, RepositoryError>> =>
  runD1(async () => {
    const stale = StaleAuthorRow.safeParse(
      await d1PrepareTyped(
        db,
        qb
          .select({
            kind: t.statusSearchStaleAuthors.kind,
            author: t.statusSearchStaleAuthors.author,
            after_id: t.statusSearchStaleAuthors.afterId,
            generation: t.statusSearchStaleAuthors.generation,
          })
          .from(t.statusSearchStaleAuthors)
          .limit(1),
      ).first(),
    );
    if (!stale.success) {
      return { scanned: 0, chained: false };
    }
    const { kind, author, after_id: after, generation } = stale.data;
    const { results } = await d1PrepareTyped(
      db,
      kind === "Local"
        ? sql`SELECT id FROM statuses
             WHERE account_id = ${author} AND visibility = 'public' AND id > ${after} ORDER BY id LIMIT ${pageSize}`
        : sql`SELECT id FROM remote_statuses
             WHERE actor_uri = ${author} AND visibility = 'public' AND id > ${after} ORDER BY id LIMIT ${pageSize}`,
    ).all();
    const ids = parseRows(z.object({ id: z.string() }), results).map((row) => row.id);
    const idsJson = JSON.stringify(ids);
    const documents = sql`SELECT id FROM status_search_documents
      WHERE ${kind === "Local" ? sql`status_id` : sql`remote_status_id`} IN ${jsonValues(idsJson)}`;
    const last = ids.at(-1);
    await db.batch([
      d1PrepareTyped(db, sql`DELETE FROM status_search WHERE rowid IN (${documents})`),
      d1PrepareTyped(
        db,
        sql`INSERT INTO status_search (rowid, text, tags, scope)
           SELECT id, text, tags, scope FROM status_search_rows WHERE id IN (${documents})`,
      ),
      ids.length === pageSize && last !== undefined
        ? d1PrepareTyped(
            db,
            qb
              .update(t.statusSearchStaleAuthors)
              .set({ afterId: last })
              .where(
                and(
                  eq(t.statusSearchStaleAuthors.kind, kind),
                  eq(t.statusSearchStaleAuthors.author, author),
                  eq(t.statusSearchStaleAuthors.generation, generation),
                ),
              ),
          )
        : d1PrepareTyped(
            db,
            qb
              .delete(t.statusSearchStaleAuthors)
              .where(
                and(
                  eq(t.statusSearchStaleAuthors.kind, kind),
                  eq(t.statusSearchStaleAuthors.author, author),
                  eq(t.statusSearchStaleAuthors.generation, generation),
                ),
              ),
          ),
    ]);
    return { scanned: Math.max(ids.length, 1), chained: true };
  });
