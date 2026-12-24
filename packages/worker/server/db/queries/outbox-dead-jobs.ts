import { and, asc, eq, lte, or, sql } from "drizzle-orm";
import { inJsonList, qb, statement } from "../builder";
import * as t from "../schema";

export const deleteDeadOutboxJobs = statement<[idsJson: string]>((idsJson) =>
  qb.delete(t.outboxDeadJobs).where(inJsonList(t.outboxDeadJobs.id, idsJson)),
);

/**
 * The stored dead jobs a requeue names (`select` is `All`, `JobKind` or
 * `Ids`), last seen at or before `seenBefore`, oldest first.
 */
export const listDeadOutboxJobs = statement<
  [seenBefore: string, select: string, jobKind: string, idsJson: string, limit: number]
>((seenBefore, select, jobKind, idsJson, limit) =>
  qb
    .select({ id: t.outboxDeadJobs.id, body_json: t.outboxDeadJobs.bodyJson })
    .from(t.outboxDeadJobs)
    .where(
      and(
        lte(t.outboxDeadJobs.lastSeenAt, seenBefore),
        or(
          sql`${select} = 'All'`,
          and(sql`${select} = 'JobKind'`, eq(t.outboxDeadJobs.jobKind, jobKind)),
          and(sql`${select} = 'Ids'`, inJsonList(t.outboxDeadJobs.id, idsJson)),
        ),
      ),
    )
    .orderBy(asc(t.outboxDeadJobs.firstSeenAt), asc(t.outboxDeadJobs.id))
    .limit(limit),
);

/**
 * A dead-lettered outbox job; the same body again counts on its row.
 */
export const upsertDeadOutboxJob = statement<
  [
    id: string,
    jobKind: string,
    reason: string,
    bodyJson: string,
    attempts: number,
    error: string,
    seenAt: string,
  ]
>((id, jobKind, reason, bodyJson, attempts, error, seenAt) =>
  qb
    .insert(t.outboxDeadJobs)
    .values({
      id: id,
      jobKind: jobKind,
      reason: reason,
      bodyJson: bodyJson,
      attempts: attempts,
      deadCount: 1,
      error: error,
      firstSeenAt: seenAt,
      lastSeenAt: seenAt,
    })
    .onConflictDoUpdate({
      target: t.outboxDeadJobs.id,
      set: {
        reason: sql`excluded.reason`,
        attempts: sql`excluded.attempts`,
        deadCount: sql`${t.outboxDeadJobs.deadCount} + 1`,
        error: sql`excluded.error`,
        lastSeenAt: sql`excluded.last_seen_at`,
      },
    }),
);
