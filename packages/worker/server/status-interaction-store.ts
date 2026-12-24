import { type SQL, sql } from "drizzle-orm";
import { StatusTarget, type StatusTargetValue } from "@tstodon/domain";
import { err, ok, type Result } from "neverthrow";
import { z } from "zod";
import { jsonStringArray, parseRows, type RepositoryError, runD1, runD1Batch } from "./d1";
import { jsonValues } from "./db/builder";
import { newEntityId } from "./ids";
import { nowIso } from "./clock";
import { type IdCursor, idCursorFragment, newestFirst } from "./id-cursor";
import { statusTargetColumns } from "./status-store";
import { d1PrepareTyped, queryTyped, runTyped } from "./typed-sql";
import {
  deleteBookmark as deleteBookmarkSql,
  insertBookmarkOrIgnore as insertBookmarkOrIgnoreSql,
} from "./db/queries/bookmarks";
import {
  deleteFavourite as deleteFavouriteSql,
  insertFavouriteOrIgnore as insertFavouriteOrIgnoreSql,
} from "./db/queries/favourites";
import { statusStatsByIdsJson as statusStatsByIdsJsonSql } from "./db/queries/status-stats";
import { listLocalBoosterFollowerInboxes as listLocalBoosterFollowerInboxesSql } from "./db/queries/statuses";

const IdRow = z.object({ id: z.string() });
const AccountIdRow = z.object({ account_id: z.string() });

/** Favourite a status; resolves to the new favourite's id, or nothing when it was already one. */
export const favouriteStatus = async (
  db: D1Database,
  accountId: string,
  target: StatusTargetValue,
): Promise<Result<string | undefined, RepositoryError>> =>
  runD1(async () => {
    const rows = await queryTyped(
      db,
      insertFavouriteOrIgnoreSql(
        newEntityId(),
        accountId,
        ...statusTargetColumns(target),
        nowIso(),
      ),
      IdRow,
    );
    return rows[0]?.id;
  });

/** Drop a favourite; resolves to its id, or nothing when there was none. */
export const unfavouriteStatus = async (
  db: D1Database,
  accountId: string,
  target: StatusTargetValue,
): Promise<Result<string | undefined, RepositoryError>> =>
  runD1(async () => {
    const rows = await queryTyped(
      db,
      deleteFavouriteSql(accountId, ...statusTargetColumns(target)),
      IdRow,
    );
    return rows[0]?.id;
  });

export const bookmarkStatus = async (
  db: D1Database,
  accountId: string,
  target: StatusTargetValue,
): Promise<Result<void, RepositoryError>> =>
  runD1(async () => {
    await runTyped(
      db,
      insertBookmarkOrIgnoreSql(newEntityId(), accountId, ...statusTargetColumns(target), nowIso()),
    );
  });

/** Drop a bookmark; resolves to its id, or nothing when there was none. */
export const unbookmarkStatus = async (
  db: D1Database,
  accountId: string,
  target: StatusTargetValue,
): Promise<Result<string | undefined, RepositoryError>> =>
  runD1(async () => {
    const rows = await queryTyped(
      db,
      deleteBookmarkSql(accountId, ...statusTargetColumns(target)),
      IdRow,
    );
    return rows[0]?.id;
  });

const EngagedRowSchema = z.object({
  id: z.string(),
  local_status_id: z.string().nullable(),
  remote_status_id: z.string().nullable(),
});

/** A favourite or bookmark: its row id, which pages the list, and its status. */
export type EngagedTarget = Readonly<{ id: string; target: StatusTargetValue }>;

/**
 * A page of an account's favourites or bookmarks by row id, as Mastodon's
 * `current_account.favourites.to_a_paginated_by_id`; read through the
 * `(account_id, id)` index.
 */
export const pageEngagedTargetsSql = (
  table: "favourites" | "bookmarks",
  accountId: string,
  limit: number,
  cursor: IdCursor,
): SQL => {
  const { where, order } = idCursorFragment(cursor);
  return sql`SELECT id, local_status_id, remote_status_id FROM ${sql.raw(table)}
      WHERE account_id = ${accountId} ${where} ${order} LIMIT ${limit}`;
};

const listEngagedTargets = async (
  db: D1Database,
  table: "favourites" | "bookmarks",
  accountId: string,
  limit: number,
  cursor: IdCursor,
): Promise<Result<ReadonlyArray<EngagedTarget>, RepositoryError>> =>
  runD1(async () => {
    const { results } = await d1PrepareTyped(
      db,
      pageEngagedTargetsSql(table, accountId, limit, cursor),
    ).all();
    return newestFirst(
      cursor,
      parseRows(EngagedRowSchema, results).flatMap((row) => {
        const target = StatusTarget.parse(
          row.local_status_id
            ? { kind: "LocalStatus", statusId: row.local_status_id }
            : { kind: "RemoteStatus", statusId: row.remote_status_id },
        );
        return target.isOk() ? [{ id: row.id, target: target.value }] : [];
      }),
    );
  });

/** The account's favourites, local and remote statuses alike, newest favourite first. */
export const listFavouritedTargets = (
  db: D1Database,
  accountId: string,
  limit: number,
  cursor: IdCursor = {},
): Promise<Result<ReadonlyArray<EngagedTarget>, RepositoryError>> =>
  listEngagedTargets(db, "favourites", accountId, limit, cursor);

/** The account's bookmarks, local and remote statuses alike, newest bookmark first. */
export const listBookmarkedTargets = (
  db: D1Database,
  accountId: string,
  limit: number,
  cursor: IdCursor = {},
): Promise<Result<ReadonlyArray<EngagedTarget>, RepositoryError>> =>
  listEngagedTargets(db, "bookmarks", accountId, limit, cursor);

export type StatusInteractionCounts = Readonly<{
  favourites: number;
  reblogs: number;
  quotes: number;
  replies: number;
  favourited: boolean;
  reblogged: boolean;
  bookmarked: boolean;
}>;

export const NO_STATUS_INTERACTIONS: StatusInteractionCounts = {
  favourites: 0,
  reblogs: 0,
  quotes: 0,
  replies: 0,
  favourited: false,
  reblogged: false,
  bookmarked: false,
};

const StatusStatsRow = z.object({
  status_id: z.string(),
  favourites_count: z.number(),
  reblogs_count: z.number(),
  quotes_count: z.number(),
  replies_count: z.number(),
});

/**
 * The counters triggers keep in `status_stats` for local and
 * remote statuses alike, and with a viewer whether they favourited, boosted
 * or bookmarked each.
 */
export const statusInteractionCountsByIds = async (
  db: D1Database,
  statusIds: ReadonlyArray<string>,
  viewerId: string | undefined,
): Promise<Result<Map<string, StatusInteractionCounts>, RepositoryError>> => {
  const unique = [...new Set(statusIds.filter((id) => id.length > 0))];
  if (unique.length === 0) {
    return ok(new Map<string, StatusInteractionCounts>());
  }

  const idsJson = jsonStringArray(unique);
  const statements: D1PreparedStatement[] = [d1PrepareTyped(db, statusStatsByIdsJsonSql(idsJson))];
  if (viewerId) {
    // One equality branch per target column, so each reads the viewer's
    // (account, status) index entries instead of every row the viewer has.
    const viewerTargets = (table: "favourites" | "bookmarks") =>
      d1PrepareTyped(
        db,
        sql`SELECT local_status_id AS status_id FROM ${sql.raw(table)}
           WHERE account_id = ${viewerId} AND local_status_id IN ${jsonValues(idsJson)}
           UNION ALL
           SELECT remote_status_id AS status_id FROM ${sql.raw(table)}
           WHERE account_id = ${viewerId} AND remote_status_id IN ${jsonValues(idsJson)}`,
      );
    statements.push(
      viewerTargets("favourites"),
      d1PrepareTyped(
        db,
        sql`SELECT reblog_of_id AS status_id FROM statuses
           WHERE kind = 'LocalReblog' AND account_id = ${viewerId} AND reblog_of_id IN ${jsonValues(idsJson)}
           UNION ALL
           SELECT reblog_of_remote_id AS status_id FROM statuses
           WHERE kind = 'LocalReblog' AND account_id = ${viewerId} AND reblog_of_remote_id IN ${jsonValues(idsJson)}`,
      ),
      viewerTargets("bookmarks"),
    );
  }
  const batched = await runD1Batch(db, statements);
  if (batched.isErr()) {
    return err(batched.error);
  }
  const stats = new Map(
    parseRows(StatusStatsRow, batched.value[0]?.results).map((row) => [row.status_id, row]),
  );
  const viewerSet = (index: number): ReadonlySet<string> =>
    new Set(
      viewerId
        ? parseRows(z.object({ status_id: z.string() }), batched.value[index]?.results).map(
            (row) => row.status_id,
          )
        : [],
    );
  const favourited = viewerSet(1);
  const reblogged = viewerSet(2);
  const bookmarked = viewerSet(3);
  return ok(
    new Map(
      unique.map((id): [string, StatusInteractionCounts] => [
        id,
        {
          favourites: stats.get(id)?.favourites_count ?? 0,
          reblogs: stats.get(id)?.reblogs_count ?? 0,
          quotes: stats.get(id)?.quotes_count ?? 0,
          replies: stats.get(id)?.replies_count ?? 0,
          favourited: favourited.has(id),
          reblogged: reblogged.has(id),
          bookmarked: bookmarked.has(id),
        },
      ]),
    ),
  );
};

/**
 * An account that favourited or boosted a status: a local account, or a remote
 * actor whose `Like`/`Announce` was stored.
 */
export type StatusBooster =
  | Readonly<{ kind: "Local"; id: string; accountId: string; createdAt: string }>
  | Readonly<{ kind: "Remote"; id: string; actorUri: string; createdAt: string }>;

const BoosterRow = z.object({ id: z.string(), actor: z.string(), created_at: z.string() });
type BoosterRow = z.infer<typeof BoosterRow>;

/**
 * Merge both halves of an engagement count around the cursor. Each side is
 * read with the same id condition, so the global page is always inside the
 * union of the two sides.
 */
const mergeStatusBoosters = (
  local: ReadonlyArray<BoosterRow>,
  remote: ReadonlyArray<BoosterRow>,
  limit: number,
  ascending: boolean,
): ReadonlyArray<StatusBooster> =>
  [
    ...local.map((row) => ({ ...row, kind: "Local" as const })),
    ...remote.map((row) => ({ ...row, kind: "Remote" as const })),
  ]
    .toSorted((left, right) =>
      ascending ? left.id.localeCompare(right.id) : right.id.localeCompare(left.id),
    )
    .slice(0, limit)
    .map((row) =>
      row.kind === "Local"
        ? { kind: row.kind, id: row.id, accountId: row.actor, createdAt: row.created_at }
        : { kind: row.kind, id: row.id, actorUri: row.actor, createdAt: row.created_at },
    );

/** True when `min_id` asks for the oldest-first side of the page. */
const cursorAscending = (cursor: IdCursor): boolean => (cursor.minId ?? "").length > 0;

export const listStatusFavouritedBy = async (
  db: D1Database,
  target: StatusTargetValue,
  limit: number,
  cursor: IdCursor = {},
): Promise<Result<ReadonlyArray<StatusBooster>, RepositoryError>> =>
  runD1(async () => {
    const { where, order } = idCursorFragment(cursor);
    const [localId, remoteId] = statusTargetColumns(target);
    const local = await d1PrepareTyped(
      db,
      sql`SELECT id, account_id AS actor, created_at FROM favourites
         WHERE (local_status_id = ${localId} OR remote_status_id = ${remoteId}) ${where} ${order} LIMIT ${limit}`,
    ).all();
    const remote = await d1PrepareTyped(
      db,
      sql`SELECT id, remote_actor_uri AS actor, created_at FROM remote_favourites
         WHERE status_id = ${target.statusId} ${where} ${order} LIMIT ${limit}`,
    ).all();
    return mergeStatusBoosters(
      parseRows(BoosterRow, local.results),
      parseRows(BoosterRow, remote.results),
      limit,
      cursorAscending(cursor),
    );
  });

export const listStatusRebloggedBy = async (
  db: D1Database,
  target: StatusTargetValue,
  limit: number,
  cursor: IdCursor = {},
): Promise<Result<ReadonlyArray<StatusBooster>, RepositoryError>> =>
  runD1(async () => {
    const { where, order } = idCursorFragment(cursor);
    const [localId, remoteId] = statusTargetColumns(target);
    const local = await d1PrepareTyped(
      db,
      sql`SELECT id, account_id AS actor, created_at FROM statuses
         WHERE kind = 'LocalReblog' AND (reblog_of_id = ${localId} OR reblog_of_remote_id = ${remoteId})
         ${where} ${order} LIMIT ${limit}`,
    ).all();
    const remote = await d1PrepareTyped(
      db,
      sql`SELECT id, remote_actor_uri AS actor, created_at FROM remote_announces
         WHERE status_id = ${target.statusId} ${where} ${order} LIMIT ${limit}`,
    ).all();
    return mergeStatusBoosters(
      parseRows(BoosterRow, local.results),
      parseRows(BoosterRow, remote.results),
      limit,
      cursorAscending(cursor),
    );
  });

const BoosterFollowerInboxRow = z.object({
  inbox_uri: z.string(),
  shared_inbox_uri: z.string().nullable(),
});

/** The delivery inboxes of the accepted remote followers of the local accounts that boost the target. */
export const listLocalBoosterFollowerInboxes = async (
  db: D1Database,
  target: StatusTargetValue,
): Promise<Result<ReadonlyArray<string>, RepositoryError>> =>
  runD1(async () => {
    const rows = await queryTyped(
      db,
      listLocalBoosterFollowerInboxesSql(...statusTargetColumns(target)),
      BoosterFollowerInboxRow,
    );
    return [...new Set(rows.map((row) => row.shared_inbox_uri ?? row.inbox_uri))];
  });

/**
 * Up to `limit` local accounts that shared the target, each once: those
 * that boost it, then those with a status that quotes it, whatever the
 * quote's state (Mastodon's `Forwarder#shared_by_account_ids`).
 */
export const listLocalSharerAccountIds = async (
  db: D1Database,
  target: StatusTargetValue,
  limit: number,
): Promise<Result<ReadonlyArray<string>, RepositoryError>> =>
  runD1(async () => {
    const [localId, remoteId] = statusTargetColumns(target);
    const [boosters, quoters] = await db.batch([
      d1PrepareTyped(
        db,
        sql`SELECT account_id FROM statuses
           WHERE kind = 'LocalReblog' AND (reblog_of_id = ${localId} OR reblog_of_remote_id = ${remoteId})
           GROUP BY account_id ORDER BY MIN(id) LIMIT ${limit}`,
      ),
      d1PrepareTyped(
        db,
        sql`SELECT s.account_id FROM status_quotes q
           JOIN statuses s ON s.id = q.status_id
           WHERE q.quoted_status_id = ${localId} OR q.quoted_remote_status_id = ${remoteId}
           GROUP BY s.account_id ORDER BY MIN(s.id) LIMIT ${limit}`,
      ),
    ]);
    const ids = [...(boosters?.results ?? []), ...(quoters?.results ?? [])];
    return [...new Set(parseRows(AccountIdRow, ids).map((row) => row.account_id))].slice(0, limit);
  });

/**
 * The next `limit` local accounts, by id after `afterAccountId` (empty for
 * the first page), that currently boost the target, each once.
 */
export const listLocalBoosterAccountIdsPage = async (
  db: D1Database,
  target: StatusTargetValue,
  afterAccountId: string,
  limit: number,
): Promise<Result<ReadonlyArray<string>, RepositoryError>> =>
  runD1(async () => {
    const [localId, remoteId] = statusTargetColumns(target);
    const rows = await d1PrepareTyped(
      db,
      sql`SELECT DISTINCT account_id FROM statuses
         WHERE kind = 'LocalReblog' AND (reblog_of_id = ${localId} OR reblog_of_remote_id = ${remoteId})
           AND account_id > ${afterAccountId}
         ORDER BY account_id LIMIT ${limit}`,
    ).all();
    return parseRows(AccountIdRow, rows.results).map((row) => row.account_id);
  });
