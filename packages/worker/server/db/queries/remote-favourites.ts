import { and, eq, sql } from "drizzle-orm";
import { qb, statement } from "../builder";
import * as t from "../schema";

export const deleteRemoteFavourite = statement<[remoteActorUri: string, statusId: string]>(
  (remoteActorUri, statusId) =>
    qb
      .delete(t.remoteFavourites)
      .where(
        and(
          eq(t.remoteFavourites.remoteActorUri, remoteActorUri),
          eq(t.remoteFavourites.statusId, statusId),
        ),
      ),
);

/**
 * A `Like` whose `Undo` was handled first (`rememberUndone.sql`) is dropped.
 */
export const upsertRemoteFavourite = statement<
  [
    id: string,
    remoteActorUri: string,
    statusId: string,
    createdAt: string,
    activityId: string,
    undoneAfter: string,
  ]
>(
  (
    id,
    remoteActorUri,
    statusId,
    createdAt,
    activityId,
    undoneAfter,
  ) => sql`INSERT INTO ${t.remoteFavourites} (id, remote_actor_uri, status_id, created_at)
SELECT ${id}, ${remoteActorUri}, ${statusId}, ${createdAt}
WHERE NOT EXISTS (
  SELECT 1 FROM ${t.undoneBeforeArrival}
  WHERE actor_uri = ${remoteActorUri} AND activity_uri = ${activityId} AND created_at > ${undoneAfter}
)
ON CONFLICT(remote_actor_uri, status_id) DO NOTHING
RETURNING id`,
);
