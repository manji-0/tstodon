import { and, eq, sql } from "drizzle-orm";
import { inJsonList, qb, statement } from "../builder";
import * as t from "../schema";

export const deleteRemoteBlock = statement<[actorUri: string, accountId: string]>(
  (actorUri, accountId) =>
    qb
      .delete(t.remoteBlocks)
      .where(and(eq(t.remoteBlocks.actorUri, actorUri), eq(t.remoteBlocks.accountId, accountId))),
);

export const deleteRemoteBlockByActivity = statement<[actorUri: string, activityUri: string]>(
  (actorUri, activityUri) =>
    qb
      .delete(t.remoteBlocks)
      .where(
        and(eq(t.remoteBlocks.actorUri, actorUri), eq(t.remoteBlocks.activityUri, activityUri)),
      ),
);

export const findRemoteBlock = statement<[actorUri: string, accountId: string]>(
  (actorUri, accountId) =>
    qb
      .select({ present: sql`1`.as("present") })
      .from(t.remoteBlocks)
      .where(and(eq(t.remoteBlocks.actorUri, actorUri), eq(t.remoteBlocks.accountId, accountId)))
      .limit(1),
);

export const findRemoteBlocksOfAccountJson = statement<[actorUrisJson: string, accountId: string]>(
  (actorUrisJson, accountId) =>
    qb
      .select({ actor_uri: t.remoteBlocks.actorUri })
      .from(t.remoteBlocks)
      .where(
        and(
          inJsonList(t.remoteBlocks.actorUri, actorUrisJson),
          eq(t.remoteBlocks.accountId, accountId),
        ),
      ),
);

/**
 * A `Block` whose `Undo` was handled first (`rememberUndone.sql`) is dropped.
 * A block already held takes the new `Block`'s id, as Mastodon's.
 */
export const insertRemoteBlock = statement<
  [actorUri: string, accountId: string, activityUri: string, createdAt: string, undoneAfter: string]
>(
  (
    actorUri,
    accountId,
    activityUri,
    createdAt,
    undoneAfter,
  ) => sql`INSERT INTO ${t.remoteBlocks} (actor_uri, account_id, activity_uri, created_at)
SELECT ${actorUri}, ${accountId}, ${activityUri}, ${createdAt}
WHERE NOT EXISTS (
  SELECT 1 FROM ${t.undoneBeforeArrival}
  WHERE actor_uri = ${actorUri} AND activity_uri = ${activityUri} AND created_at > ${undoneAfter}
)
ON CONFLICT (actor_uri, account_id) DO UPDATE SET activity_uri = excluded.activity_uri`,
);
