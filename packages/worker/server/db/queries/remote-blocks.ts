import { and, eq, sql } from "drizzle-orm";
import { inJsonList, qb } from "../builder";
import * as t from "../schema";

export const deleteRemoteBlock = (actorUri: string, accountId: string) =>
  qb
    .delete(t.remoteBlocks)
    .where(and(eq(t.remoteBlocks.actorUri, actorUri), eq(t.remoteBlocks.accountId, accountId)));

export const deleteRemoteBlockByActivity = (actorUri: string, activityUri: string) =>
  qb
    .delete(t.remoteBlocks)
    .where(and(eq(t.remoteBlocks.actorUri, actorUri), eq(t.remoteBlocks.activityUri, activityUri)));

export const findRemoteBlock = (actorUri: string, accountId: string) =>
  qb
    .select({ present: sql`1`.as("present") })
    .from(t.remoteBlocks)
    .where(and(eq(t.remoteBlocks.actorUri, actorUri), eq(t.remoteBlocks.accountId, accountId)))
    .limit(1);

export const findRemoteBlocksOfAccountJson = (actorUrisJson: string, accountId: string) =>
  qb
    .select({ actor_uri: t.remoteBlocks.actorUri })
    .from(t.remoteBlocks)
    .where(
      and(
        inJsonList(t.remoteBlocks.actorUri, actorUrisJson),
        eq(t.remoteBlocks.accountId, accountId),
      ),
    );

/**
 * A `Block` whose `Undo` was handled first (`rememberUndone.sql`) is dropped.
 * A block already held takes the new `Block`'s id, as Mastodon's.
 */
export const insertRemoteBlock = (
  actorUri: string,
  accountId: string,
  activityUri: string,
  createdAt: string,
  undoneAfter: string,
) => sql`INSERT INTO ${t.remoteBlocks} (actor_uri, account_id, activity_uri, created_at)
SELECT ${actorUri}, ${accountId}, ${activityUri}, ${createdAt}
WHERE NOT EXISTS (
  SELECT 1 FROM ${t.undoneBeforeArrival}
  WHERE actor_uri = ${actorUri} AND activity_uri = ${activityUri} AND created_at > ${undoneAfter}
)
ON CONFLICT (actor_uri, account_id) DO UPDATE SET activity_uri = excluded.activity_uri`;
