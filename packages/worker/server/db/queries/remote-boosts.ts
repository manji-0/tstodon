import { and, eq, sql } from "drizzle-orm";
import { qb, statement } from "../builder";
import * as t from "../schema";

export const deleteRemoteBoostByActivity = statement<[activityId: string, actorUri: string]>(
  (activityId, actorUri) =>
    qb
      .delete(t.remoteBoosts)
      .where(and(eq(t.remoteBoosts.activityId, activityId), eq(t.remoteBoosts.actorUri, actorUri)))
      .returning({ id: t.remoteBoosts.id }),
);

export const findRemoteBoostById = statement<[id: string]>((id) =>
  qb
    .select({
      id: t.remoteBoosts.id,
      actor_uri: t.remoteBoosts.actorUri,
      activity_id: t.remoteBoosts.activityId,
      local_status_id: t.remoteBoosts.localStatusId,
      remote_status_id: t.remoteBoosts.remoteStatusId,
      visibility: t.remoteBoosts.visibility,
      published_at: t.remoteBoosts.publishedAt,
    })
    .from(t.remoteBoosts)
    .where(eq(t.remoteBoosts.id, id)),
);

/**
 * An `Announce` whose `Undo` was handled first (`rememberUndone.sql`) is dropped.
 */
export const insertRemoteBoost = statement<
  [
    id: string,
    actorUri: string,
    activityId: string,
    localStatusId: string | null,
    remoteStatusId: string | null,
    visibility: string,
    publishedAt: string,
    createdAt: string,
    undoneAfter: string,
  ]
>(
  (
    id,
    actorUri,
    activityId,
    localStatusId,
    remoteStatusId,
    visibility,
    publishedAt,
    createdAt,
    undoneAfter,
  ) => sql`INSERT INTO ${t.remoteBoosts} (
  id, actor_uri, activity_id, local_status_id, remote_status_id, visibility, published_at, created_at
)
SELECT ${id}, ${actorUri}, ${activityId}, ${localStatusId}, ${remoteStatusId}, ${visibility}, ${publishedAt}, ${createdAt}
WHERE NOT EXISTS (
  SELECT 1 FROM ${t.undoneBeforeArrival}
  WHERE actor_uri = ${actorUri} AND activity_uri = ${activityId} AND created_at > ${undoneAfter}
)
ON CONFLICT DO NOTHING
RETURNING id`,
);
