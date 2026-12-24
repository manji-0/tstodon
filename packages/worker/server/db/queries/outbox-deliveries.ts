import { and, asc, eq, gt, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import { literal, qb } from "../builder";
import * as t from "../schema";

export const cancelRemoteActorDeliveries = (
  actorUri: string,
  updatedAt: string,
) => sql`UPDATE ${t.outboxDeliveries}
SET kind = 'Failed', reason_kind = 'Permanent', attempt_count = 0, http_status = 410,
    updated_at = ${updatedAt}
WHERE kind = 'Queued'
  AND inbox_url IN (
    SELECT COALESCE(shared_inbox_uri, inbox_uri) FROM ${t.remoteActors} WHERE actor_uri = ${actorUri}
    UNION
    SELECT inbox_uri FROM ${t.remoteActors} WHERE actor_uri = ${actorUri}
  )
  AND NOT EXISTS (
    SELECT 1 FROM ${t.remoteActors} other
    WHERE other.actor_uri <> ${actorUri}
      AND (other.inbox_uri = outbox_deliveries.inbox_url
           OR other.shared_inbox_uri = outbox_deliveries.inbox_url)
  )`;

/**
 * The earliest next attempt among an activity's `Queued` targets (only
 * `$2`'s when given); NULL first, for a target never attempted. No row when
 * none is `Queued`.
 */
export const findNextOutboxTargetDue = (activityId: string, inboxUrl: string | null) =>
  qb
    .select({ next_attempt_at: t.outboxDeliveries.nextAttemptAt })
    .from(t.outboxDeliveries)
    .where(
      and(
        eq(t.outboxDeliveries.activityId, activityId),
        isNotNull(t.outboxDeliveries.inboxUrl),
        eq(t.outboxDeliveries.kind, literal("Queued")),
        or(sql`${inboxUrl} IS NULL`, sql`${t.outboxDeliveries.inboxUrl} = ${inboxUrl}`),
      ),
    )
    .orderBy(asc(t.outboxDeliveries.nextAttemptAt))
    .limit(1);

export const findOutboxFanout = (activityId: string) =>
  qb
    .select({
      kind: t.outboxDeliveries.kind,
      reason_kind: t.outboxDeliveries.reasonKind,
      attempt_count: t.outboxDeliveries.attemptCount,
      http_status: t.outboxDeliveries.httpStatus,
      inbox_url: t.outboxDeliveries.inboxUrl,
    })
    .from(t.outboxDeliveries)
    .where(and(eq(t.outboxDeliveries.activityId, activityId), isNull(t.outboxDeliveries.inboxUrl)));

export const findOutboxTarget = (activityId: string, inboxUrl: string) =>
  qb
    .select({
      kind: t.outboxDeliveries.kind,
      reason_kind: t.outboxDeliveries.reasonKind,
      attempt_count: t.outboxDeliveries.attemptCount,
      http_status: t.outboxDeliveries.httpStatus,
      inbox_url: t.outboxDeliveries.inboxUrl,
    })
    .from(t.outboxDeliveries)
    .where(
      and(eq(t.outboxDeliveries.activityId, activityId), eq(t.outboxDeliveries.inboxUrl, inboxUrl)),
    );

export const insertOutboxDeliveryFanout = (
  id: string,
  activityId: string,
  kind: string,
  attemptCount: number,
  createdAt: string,
  updatedAt: string,
) =>
  qb.insert(t.outboxDeliveries).values({
    id: id,
    activityId: activityId,
    kind: kind,
    attemptCount: attemptCount,
    createdAt: createdAt,
    updatedAt: updatedAt,
  });

export const insertOutboxTargetOrIgnore = (
  id: string,
  activityId: string,
  kind: string,
  attemptCount: number,
  inboxUrl: string,
  createdAt: string,
  updatedAt: string,
) => sql`INSERT OR IGNORE INTO ${t.outboxDeliveries}
 (id, activity_id, kind, attempt_count, inbox_url, created_at, updated_at)
VALUES (${id}, ${activityId}, ${kind}, ${attemptCount}, ${inboxUrl}, ${createdAt}, ${updatedAt})`;

/**
 * The targets of an activity in one statement, whatever their number:
 * `targetsJson` is an array of `[id, inboxUrl, kind, reasonKind]`, with a
 * null `reasonKind` for a `Queued` target. A target already there keeps its
 * state.
 */
export const insertOutboxTargets = (
  activityId: string,
  targetsJson: string,
  createdAt: string,
) => sql`INSERT OR IGNORE INTO ${t.outboxDeliveries}
 (id, activity_id, kind, reason_kind, attempt_count, inbox_url, created_at, updated_at)
SELECT json_extract(value, '$[0]'), ${activityId}, json_extract(value, '$[2]'),
       json_extract(value, '$[3]'), 0, json_extract(value, '$[1]'), ${createdAt}, ${createdAt}
FROM json_each(${targetsJson})`;

export const insertSettledOutboxTargetOrIgnore = (
  id: string,
  activityId: string,
  kind: string,
  reasonKind: string,
  inboxUrl: string,
  createdAt: string,
  updatedAt: string,
) => sql`INSERT OR IGNORE INTO ${t.outboxDeliveries}
 (id, activity_id, kind, reason_kind, attempt_count, inbox_url, created_at, updated_at)
VALUES (${id}, ${activityId}, ${kind}, ${reasonKind}, 0, ${inboxUrl}, ${createdAt}, ${updatedAt})`;

/**
 * An activity's `Queued` targets (only `$2`'s when given) after `$3` in
 * inbox order whose next attempt is due by `$4`; a target never attempted
 * (no next attempt yet) is always due.
 */
export const listDueOutboxTargets = (
  activityId: string,
  inboxUrl: string | null,
  afterInboxUrl: string,
  dueBy: string,
  limit: number,
) =>
  qb
    .select({
      inbox_url: t.outboxDeliveries.inboxUrl,
      attempt_count: t.outboxDeliveries.attemptCount,
    })
    .from(t.outboxDeliveries)
    .where(
      and(
        eq(t.outboxDeliveries.activityId, activityId),
        gt(t.outboxDeliveries.inboxUrl, afterInboxUrl),
        eq(t.outboxDeliveries.kind, literal("Queued")),
        or(sql`${inboxUrl} IS NULL`, sql`${t.outboxDeliveries.inboxUrl} = ${inboxUrl}`),
        or(isNull(t.outboxDeliveries.nextAttemptAt), lte(t.outboxDeliveries.nextAttemptAt, dueBy)),
      ),
    )
    .orderBy(asc(t.outboxDeliveries.inboxUrl))
    .limit(limit);

export const listStuckOutboxTargets = (dueBefore: string, limit: number) =>
  qb
    .select({
      activity_id: t.outboxDeliveries.activityId,
      inbox_url: t.outboxDeliveries.inboxUrl,
      attempt_count: t.outboxDeliveries.attemptCount,
      created_at: t.outboxDeliveries.createdAt,
    })
    .from(t.outboxDeliveries)
    .where(
      and(
        eq(t.outboxDeliveries.kind, literal("Queued")),
        isNotNull(t.outboxDeliveries.inboxUrl),
        sql`COALESCE(${t.outboxDeliveries.nextAttemptAt}, ${t.outboxDeliveries.updatedAt}) < ${dueBefore}`,
      ),
    )
    .orderBy(
      asc(sql`COALESCE(${t.outboxDeliveries.nextAttemptAt}, ${t.outboxDeliveries.updatedAt})`),
    )
    .limit(limit);

export const postponeOutboxTarget = (nextAttemptAt: string, activityId: string, inboxUrl: string) =>
  qb
    .update(t.outboxDeliveries)
    .set({ nextAttemptAt: nextAttemptAt })
    .where(
      and(
        eq(t.outboxDeliveries.activityId, activityId),
        eq(t.outboxDeliveries.inboxUrl, inboxUrl),
        eq(t.outboxDeliveries.kind, literal("Queued")),
      ),
    );

/**
 * Up to `limit` of the oldest delivery rows in a final state, last changed
 * before `updatedBefore`: a target `Delivered` or `Failed`, a fan-out row
 * `Expanded` or `Delivered`. `Queued` rows, and any state not listed here,
 * stay. The list matches `idx_outbox_deliveries_finished`, so the scan only
 * visits rows it may delete.
 */
export const pruneTerminalDeliveries = (updatedBefore: string, limit: number) =>
  qb.delete(t.outboxDeliveries).where(sql`${t.outboxDeliveries.id} IN (
    SELECT id FROM outbox_deliveries
    WHERE kind IN ('Delivered', 'Failed', 'Expanded', 'Skipped')
      AND updated_at < ${updatedBefore}
    ORDER BY updated_at
    LIMIT ${limit}
  )`);

export const updateOutboxFanout = (
  kind: string,
  reasonKind: string | null,
  attemptCount: number,
  httpStatus: number | null,
  updatedAt: string,
  activityId: string,
) =>
  qb
    .update(t.outboxDeliveries)
    .set({
      kind: kind,
      reasonKind: reasonKind,
      attemptCount: attemptCount,
      httpStatus: httpStatus,
      updatedAt: updatedAt,
    })
    .where(and(eq(t.outboxDeliveries.activityId, activityId), isNull(t.outboxDeliveries.inboxUrl)));

export const updateOutboxTarget = (
  kind: string,
  reasonKind: string | null,
  attemptCount: number,
  httpStatus: number | null,
  updatedAt: string,
  activityId: string,
  inboxUrl: string,
  nextAttemptAt: string | null,
) =>
  qb
    .update(t.outboxDeliveries)
    .set({
      kind: kind,
      reasonKind: reasonKind,
      attemptCount: attemptCount,
      httpStatus: httpStatus,
      updatedAt: updatedAt,
      nextAttemptAt: nextAttemptAt,
    })
    .where(
      and(
        eq(t.outboxDeliveries.activityId, activityId),
        eq(t.outboxDeliveries.inboxUrl, inboxUrl),
        eq(t.outboxDeliveries.kind, literal("Queued")),
      ),
    );
