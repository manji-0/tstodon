import { and, eq, sql } from "drizzle-orm";
import { qb, statement } from "../builder";
import * as t from "../schema";

export const deleteRemoteAnnounce = statement<[remoteActorUri: string, statusId: string]>(
  (remoteActorUri, statusId) =>
    qb
      .delete(t.remoteAnnounces)
      .where(
        and(
          eq(t.remoteAnnounces.remoteActorUri, remoteActorUri),
          eq(t.remoteAnnounces.statusId, statusId),
        ),
      ),
);

export const deleteRemoteAnnounceByActivity = statement<
  [remoteActorUri: string, activityId: string]
>((remoteActorUri, activityId) =>
  qb
    .delete(t.remoteAnnounces)
    .where(
      and(
        eq(t.remoteAnnounces.remoteActorUri, remoteActorUri),
        eq(t.remoteAnnounces.activityId, activityId),
      ),
    )
    .returning({ status_id: t.remoteAnnounces.statusId }),
);

/**
 * An `Announce` whose `Undo` was handled first (`rememberUndone.sql`) is dropped.
 */
export const upsertRemoteAnnounce = statement<
  [
    id: string,
    remoteActorUri: string,
    statusId: string,
    activityId: string,
    createdAt: string,
    undoneAfter: string,
  ]
>(
  (
    id,
    remoteActorUri,
    statusId,
    activityId,
    createdAt,
    undoneAfter,
  ) => sql`INSERT INTO ${t.remoteAnnounces} (id, remote_actor_uri, status_id, activity_id, created_at)
SELECT ${id}, ${remoteActorUri}, ${statusId}, ${activityId}, ${createdAt}
WHERE NOT EXISTS (
  SELECT 1 FROM ${t.undoneBeforeArrival}
  WHERE actor_uri = ${remoteActorUri} AND activity_uri = ${activityId} AND created_at > ${undoneAfter}
)
ON CONFLICT(remote_actor_uri, status_id) DO UPDATE SET
  activity_id = excluded.activity_id
RETURNING id, created_at`,
);
