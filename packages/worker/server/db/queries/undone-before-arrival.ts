import { and, eq, gt, sql } from "drizzle-orm";
import { qb, statement } from "../builder";
import * as t from "../schema";

export const findUndoneBeforeArrival = statement<
  [actorUri: string, activityUri: string, undoneAfter: string]
>((actorUri, activityUri, undoneAfter) =>
  qb
    .select({ present: sql`1`.as("present") })
    .from(t.undoneBeforeArrival)
    .where(
      and(
        eq(t.undoneBeforeArrival.actorUri, actorUri),
        eq(t.undoneBeforeArrival.activityUri, activityUri),
        gt(t.undoneBeforeArrival.createdAt, undoneAfter),
      ),
    )
    .limit(1),
);

/**
 * Delete up to `limit` remembered `Undo`s made before `createdBefore`.
 */
export const pruneUndoneBeforeArrival = statement<[createdBefore: string, limit: number]>(
  (createdBefore, limit) =>
    qb.delete(t.undoneBeforeArrival).where(sql`rowid IN (
    SELECT rowid FROM undone_before_arrival
    WHERE created_at < ${createdBefore}
    ORDER BY created_at
    LIMIT ${limit}
  )`),
);

/**
 * Remember `actorUri`'s `Undo` of the activity `activityUri` (a `Like`, an
 * `Announce`, a `Block`, or one named by its id only), so that activity is
 * dropped if it comes after: each statement that stores one checks this
 * table. Written before the `Undo` deletes what it ends, so an activity
 * stored at the same time is either deleted or dropped.
 */
export const rememberUndone = statement<[actorUri: string, activityUri: string, createdAt: string]>(
  (actorUri, activityUri, createdAt) =>
    qb
      .insert(t.undoneBeforeArrival)
      .values({ actorUri: actorUri, activityUri: activityUri, createdAt: createdAt })
      .onConflictDoUpdate({
        target: [t.undoneBeforeArrival.actorUri, t.undoneBeforeArrival.activityUri],
        set: { createdAt: sql`excluded.created_at` },
      }),
);

/**
 * Remember an `Undo(Follow)` that found no follow of the target to end, so
 * its `Follow` is dropped when it comes (`upsertRemoteFollow.sql`). Run in one
 * batch with the delete of the follow: a `Follow` recorded first is ended by
 * the delete, one recorded after finds this row.
 */
export const rememberUndoneFollow = statement<
  [actorUri: string, followActivityId: string, targetAccountId: string, createdAt: string]
>(
  (
    actorUri,
    followActivityId,
    targetAccountId,
    createdAt,
  ) => sql`INSERT INTO ${t.undoneBeforeArrival} (actor_uri, activity_uri, created_at)
SELECT ${actorUri}, ${followActivityId}, ${createdAt}
WHERE NOT EXISTS (
  SELECT 1 FROM ${t.remoteFollows} WHERE remote_actor_uri = ${actorUri} AND target_account_id = ${targetAccountId}
)
ON CONFLICT (actor_uri, activity_uri) DO UPDATE SET created_at = excluded.created_at`,
);
