import { and, eq, gt, lte } from "drizzle-orm";
import { literal, qb } from "../builder";
import * as t from "../schema";

export const completeStatusIdempotency = (
  accountId: string,
  idempotencyKey: string,
  kind: string,
  statusId: string,
) =>
  qb
    .update(t.statusIdempotency)
    .set({ kind: kind, statusId: statusId })
    .where(
      and(
        eq(t.statusIdempotency.accountId, accountId),
        eq(t.statusIdempotency.idempotencyKey, idempotencyKey),
        eq(t.statusIdempotency.kind, literal("Pending")),
      ),
    )
    .returning({ idempotency_key: t.statusIdempotency.idempotencyKey });

export const findStatusIdempotency = (accountId: string, idempotencyKey: string, since: string) =>
  qb
    .select({ kind: t.statusIdempotency.kind, status_id: t.statusIdempotency.statusId })
    .from(t.statusIdempotency)
    .where(
      and(
        eq(t.statusIdempotency.accountId, accountId),
        eq(t.statusIdempotency.idempotencyKey, idempotencyKey),
        gt(t.statusIdempotency.createdAt, since),
      ),
    )
    .limit(1);

export const pruneStatusIdempotency = (accountId: string, before: string) =>
  qb
    .delete(t.statusIdempotency)
    .where(
      and(eq(t.statusIdempotency.accountId, accountId), lte(t.statusIdempotency.createdAt, before)),
    );

export const releaseStatusIdempotency = (accountId: string, idempotencyKey: string) =>
  qb
    .delete(t.statusIdempotency)
    .where(
      and(
        eq(t.statusIdempotency.accountId, accountId),
        eq(t.statusIdempotency.idempotencyKey, idempotencyKey),
      ),
    )
    .returning({ idempotency_key: t.statusIdempotency.idempotencyKey });

export const reserveStatusIdempotency = (accountId: string, idempotencyKey: string, now: string) =>
  qb
    .insert(t.statusIdempotency)
    .values({
      accountId: accountId,
      idempotencyKey: idempotencyKey,
      kind: "Pending",
      statusId: "",
      createdAt: now,
    })
    .onConflictDoNothing({
      target: [t.statusIdempotency.accountId, t.statusIdempotency.idempotencyKey],
    })
    .returning({ idempotency_key: t.statusIdempotency.idempotencyKey });
