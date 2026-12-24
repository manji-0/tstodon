import { and, asc, eq, lte, sql } from "drizzle-orm";
import { qb } from "./db/builder";
import * as t from "./db/schema";
import { d1PrepareTyped } from "./typed-sql";
import {
  type OwedStatusActivity,
  OutboxDelivery,
  PendingStatusFederation,
  type PendingStatusFederation as PendingStatusFederationValue,
} from "@tstodon/domain";
import { err, ok, type Result } from "neverthrow";
import { z } from "zod";
import { nowIso } from "./clock";
import { parseRows, type RepositoryError, runD1, runD1Batch } from "./d1";
import { newEntityId } from "./ids";

const PendingRow = z.object({
  status_id: z.string(),
  activity: z.string(),
  revision: z.number(),
  edited_at: z.string().nullable(),
  attempts: z.number(),
  next_attempt_at: z.string(),
});

const toPending = (row: z.infer<typeof PendingRow>): PendingStatusFederationValue[] => {
  const parsed = PendingStatusFederation.parse({
    statusId: row.status_id,
    activity: row.activity,
    revision: row.revision,
    ...(row.edited_at === null ? {} : { editedAt: row.edited_at }),
    attempts: row.attempts,
    nextAttemptAt: row.next_attempt_at,
  });
  return parsed.isOk() ? [parsed.value] : [];
};

/**
 * Record that the status owes `activity`, first tried and failed now, to be
 * tried again at `nextAttemptAt`; `editedAt` is when the change that owes an
 * `Update` was made. A status that already owes one keeps a `Create` (its
 * edit goes as the `Create` of its current version) and its count of tries,
 * and moves to the new revision.
 */
export const deferStatusFederation = (
  db: D1Database,
  statusId: string,
  activity: OwedStatusActivity,
  editedAt: string | undefined,
  nextAttemptAt: string,
): Promise<Result<void, RepositoryError>> =>
  runD1(async () => {
    await d1PrepareTyped(
      db,
      sql`INSERT INTO ${t.pendingStatusFederations}
           (status_id, activity, revision, edited_at, attempts, next_attempt_at, created_at)
         VALUES (${statusId}, ${activity}, 0, ${editedAt ?? null}, 1, ${nextAttemptAt}, ${nowIso()})
         ON CONFLICT (status_id) DO UPDATE SET
           activity = CASE WHEN activity = 'Create' THEN 'Create' ELSE excluded.activity END,
           revision = revision + 1,
           edited_at = COALESCE(excluded.edited_at, edited_at),
           next_attempt_at = excluded.next_attempt_at`,
    ).run();
  });

/**
 * Note a change of a status while it still owes an activity: a retry that
 * built the previous version stores nothing, and the next one is due now.
 * `editedAt` is when an edit was made; a change that is no edit (a poll's
 * counts) keeps the stored time. Resolves to whether the status owes one.
 */
export const reviseStatusFederation = (
  db: D1Database,
  statusId: string,
  editedAt: string | undefined,
): Promise<Result<boolean, RepositoryError>> =>
  runD1(async () => {
    const changed = await d1PrepareTyped(
      db,
      qb
        .update(t.pendingStatusFederations)
        .set({
          revision: sql`${t.pendingStatusFederations.revision} + 1`,
          editedAt: sql`COALESCE(${editedAt ?? null}, ${t.pendingStatusFederations.editedAt})`,
          nextAttemptAt: nowIso(),
        })
        .where(eq(t.pendingStatusFederations.statusId, statusId)),
    ).run();
    return changed.meta.changes > 0;
  });

/** The owed activities due by `now`, the longest waiting first. */
export const listDueStatusFederations = async (
  db: D1Database,
  now: string,
  limit: number,
): Promise<Result<PendingStatusFederationValue[], RepositoryError>> =>
  (
    await runD1(() =>
      d1PrepareTyped(
        db,
        qb
          .select({
            status_id: t.pendingStatusFederations.statusId,
            activity: t.pendingStatusFederations.activity,
            revision: t.pendingStatusFederations.revision,
            edited_at: t.pendingStatusFederations.editedAt,
            attempts: t.pendingStatusFederations.attempts,
            next_attempt_at: t.pendingStatusFederations.nextAttemptAt,
          })
          .from(t.pendingStatusFederations)
          .where(lte(t.pendingStatusFederations.nextAttemptAt, now))
          .orderBy(asc(t.pendingStatusFederations.nextAttemptAt))
          .limit(limit),
      ).all(),
    )
  ).map((rows) => parseRows(PendingRow, rows.results).flatMap(toPending));

/** Whether any owed activity is due by `now`. */
export const hasDueStatusFederation = async (
  db: D1Database,
  now: string,
): Promise<Result<boolean, RepositoryError>> =>
  (await listDueStatusFederations(db, now, 1)).map((rows) => rows.length > 0);

/** Count a failed try of `pending` and set its next one, unless the status changed meanwhile. */
export const postponeStatusFederation = (
  db: D1Database,
  pending: PendingStatusFederationValue,
  attempts: number,
  nextAttemptAt: string,
): Promise<Result<void, RepositoryError>> =>
  runD1(async () => {
    await d1PrepareTyped(
      db,
      qb
        .update(t.pendingStatusFederations)
        .set({ attempts: attempts, nextAttemptAt: nextAttemptAt })
        .where(
          and(
            eq(t.pendingStatusFederations.statusId, pending.statusId),
            eq(t.pendingStatusFederations.revision, pending.revision),
          ),
        ),
    ).run();
  });

/**
 * Forget the activity a status owes, unless the status changed since
 * `pending` was read: it is given up, or the status cannot send it.
 */
export const dropStatusFederation = (
  db: D1Database,
  pending: PendingStatusFederationValue,
): Promise<Result<void, RepositoryError>> =>
  runD1(async () => {
    await d1PrepareTyped(
      db,
      qb
        .delete(t.pendingStatusFederations)
        .where(
          and(
            eq(t.pendingStatusFederations.statusId, pending.statusId),
            eq(t.pendingStatusFederations.revision, pending.revision),
          ),
        ),
    ).run();
  });

/** A `QuoteRequest` that goes out with an owed `Create`, and its inboxes. */
export type OwedQuoteRequest = Readonly<{
  payload: unknown;
  deliver: ReadonlyArray<string>;
  /** The inboxes of unavailable domains, stored `Skipped`. */
  skipped: ReadonlyArray<string>;
}>;

/** The ids of the activities {@link storeOwedActivity} stored. */
export type StoredOwedActivity = Readonly<{ activityId: string; quoteRequestId?: string }>;

/**
 * Store the owed activity, signed by `accountId` with its fan-out to the
 * followers `Queued`, and the `QuoteRequest` that goes with it with its
 * targets, and forget that it is owed, in one batch, but only while the
 * status still owes it at `pending`'s revision: a status deleted or changed
 * meanwhile stores nothing, and of two retries of the same revision only one
 * stores it. Resolves to the stored activities' ids, or `undefined` when
 * nothing was stored.
 */
export const storeOwedActivity = async (
  db: D1Database,
  pending: PendingStatusFederationValue,
  accountId: string,
  payload: unknown,
  quoteRequest: OwedQuoteRequest | undefined,
  synchronizeFollowers: boolean,
): Promise<Result<StoredOwedActivity | undefined, RepositoryError>> => {
  const createdAt = nowIso();
  const owes = sql`SELECT 1 FROM pending_status_federations WHERE status_id = ${pending.statusId} AND revision = ${pending.revision}`;
  const insertActivity = (id: string, kind: string, body: unknown, synchronizes = false) =>
    d1PrepareTyped(
      db,
      sql`INSERT INTO outbound_activities
           (id, account_id, kind, payload_json, created_at, synchronize_followers)
         SELECT ${id}, ${accountId}, ${kind}, ${JSON.stringify(body)}, ${createdAt}, ${synchronizes ? 1 : 0} WHERE EXISTS (${owes})`,
    );
  const insertFanout = (id: string, kind: string) =>
    d1PrepareTyped(
      db,
      sql`INSERT INTO ${t.outboxDeliveries} (id, activity_id, kind, attempt_count, created_at, updated_at)
         SELECT ${newEntityId()}, ${id}, ${kind}, 0, ${createdAt}, ${createdAt} WHERE EXISTS (SELECT 1 FROM ${t.outboundActivities} WHERE id = ${id})`,
    );
  const activityId = newEntityId();
  const quoteRequestId = quoteRequest && newEntityId();
  const queued = OutboxDelivery.queued();
  const skipped = OutboxDelivery.skipped();
  const skippedReason = skipped.kind === "Skipped" ? skipped.reasonKind : null;
  const quoteStatements =
    quoteRequest && quoteRequestId
      ? [
          insertActivity(quoteRequestId, "QuoteRequest", quoteRequest.payload),
          insertFanout(quoteRequestId, "Expanded"),
          d1PrepareTyped(
            db,
            sql`INSERT OR IGNORE INTO ${t.outboxDeliveries}
                 (id, activity_id, kind, reason_kind, attempt_count, inbox_url, created_at, updated_at)
               SELECT json_extract(value, '$[0]'), ${quoteRequestId}, json_extract(value, '$[2]'),
                 json_extract(value, '$[3]'), 0, json_extract(value, '$[1]'), ${createdAt}, ${createdAt}
               FROM json_each(${JSON.stringify([
                 ...quoteRequest.deliver.map((inbox) => [newEntityId(), inbox, queued.kind, null]),
                 ...quoteRequest.skipped.map((inbox) => [
                   newEntityId(),
                   inbox,
                   skipped.kind,
                   skippedReason,
                 ]),
               ])}) WHERE EXISTS (SELECT 1 FROM ${t.outboundActivities} WHERE id = ${quoteRequestId})`,
          ),
        ]
      : [];
  const batched = await runD1Batch(db, [
    insertActivity(activityId, pending.activity, payload, synchronizeFollowers),
    insertFanout(activityId, queued.kind),
    ...quoteStatements,
    d1PrepareTyped(
      db,
      qb
        .delete(t.pendingStatusFederations)
        .where(
          and(
            eq(t.pendingStatusFederations.statusId, pending.statusId),
            eq(t.pendingStatusFederations.revision, pending.revision),
          ),
        ),
    ),
  ]);
  if (batched.isErr()) {
    return err(batched.error);
  }
  if ((batched.value[0]?.meta.changes ?? 0) === 0) {
    return ok(undefined);
  }
  return ok(quoteRequestId === undefined ? { activityId } : { activityId, quoteRequestId });
};
