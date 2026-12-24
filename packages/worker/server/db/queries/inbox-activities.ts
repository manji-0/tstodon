import { and, eq, sql } from "drizzle-orm";
import { literal, qb, statement } from "../builder";
import * as t from "../schema";

/**
 * Claim an activity id for this delivery, in one statement so concurrent
 * deliveries cannot both take it. A new id is inserted `Processing`; a
 * `Processing` claim made before `staleBefore` (an apply that never finished)
 * is taken over. Returns the row only when this delivery took the claim.
 */
export const claimInboxActivity = statement<
  [activityId: string, payloadJson: string, claimedAt: string, staleBefore: string]
>((activityId, payloadJson, claimedAt, staleBefore) =>
  qb
    .insert(t.inboxActivities)
    .values({
      activityId: activityId,
      kind: "Received",
      payloadJson: payloadJson,
      createdAt: claimedAt,
      state: "Processing",
    })
    .onConflictDoUpdate({
      target: t.inboxActivities.activityId,
      set: { payloadJson: sql`excluded.payload_json`, createdAt: sql`excluded.created_at` },
      setWhere: sql`${t.inboxActivities.state} = 'Processing' AND ${t.inboxActivities.createdAt} < ${staleBefore}`,
    })
    .returning({ activity_id: t.inboxActivities.activityId }),
);

/**
 * Mark a claimed activity handled: applied (`kind` is its type) or rejected
 * (`kind` is the rejection's). Later deliveries of the id are duplicates.
 */
export const completeInboxActivity = statement<[activityId: string, kind: string]>(
  (activityId, kind) =>
    qb
      .update(t.inboxActivities)
      .set({ state: "Processed", kind: sql`${kind}` })
      .where(eq(t.inboxActivities.activityId, activityId)),
);

export const findInboxActivityState = statement<[activityId: string]>((activityId) =>
  qb
    .select({ state: t.inboxActivities.state })
    .from(t.inboxActivities)
    .where(eq(t.inboxActivities.activityId, activityId)),
);

/**
 * Up to `limit` of the oldest handled activities, from before
 * `receivedBefore`. The row is only the inbox's dedupe by activity id (no
 * read uses its payload), so the retention keeps it past remote retries. A
 * `Processing` claim is left to `releaseStaleInboxClaims`.
 */
export const pruneInboxActivities = statement<[receivedBefore: string, limit: number]>(
  (receivedBefore, limit) =>
    qb.delete(t.inboxActivities).where(sql`${t.inboxActivities.activityId} IN (
    SELECT activity_id FROM inbox_activities
    WHERE state = 'Processed'
      AND created_at < ${receivedBefore}
    ORDER BY created_at
    LIMIT ${limit}
  )`),
);

/**
 * Give up a claim whose apply failed, so the sender's retry claims it again.
 * A `Processed` row stays.
 */
export const releaseInboxActivity = statement<[activityId: string]>((activityId) =>
  qb
    .delete(t.inboxActivities)
    .where(
      and(
        eq(t.inboxActivities.activityId, activityId),
        eq(t.inboxActivities.state, literal("Processing")),
      ),
    ),
);

/**
 * Up to `limit` of the claims made before `staleBefore` and never finished:
 * the Worker applying them was cut off. Deleting one lets a redelivery apply
 * the activity. The WHERE term matches `idx_inbox_activities_processing`.
 */
export const releaseStaleInboxClaims = statement<[staleBefore: string, limit: number]>(
  (staleBefore, limit) =>
    qb.delete(t.inboxActivities).where(sql`${t.inboxActivities.activityId} IN (
    SELECT activity_id FROM inbox_activities
    WHERE state = 'Processing'
      AND created_at < ${staleBefore}
    ORDER BY created_at
    LIMIT ${limit}
  )`),
);
