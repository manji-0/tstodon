import { and, eq, gt, lte, sql } from "drizzle-orm";
import { literal, qb, statement } from "../builder";
import * as t from "../schema";

export const completeStatusIdempotency = statement<
  [accountId: string, idempotencyKey: string, kind: string, statusId: string]
>((accountId, idempotencyKey, kind, statusId) =>
  qb
    .update(t.statusIdempotency)
    .set({ kind: sql`${kind}`, statusId: sql`${statusId}` })
    .where(
      and(
        eq(t.statusIdempotency.accountId, accountId),
        eq(t.statusIdempotency.idempotencyKey, idempotencyKey),
        eq(t.statusIdempotency.kind, literal("Pending")),
      ),
    )
    .returning({ idempotency_key: t.statusIdempotency.idempotencyKey }),
);

export const findStatusIdempotency = statement<
  [accountId: string, idempotencyKey: string, since: string]
>((accountId, idempotencyKey, since) =>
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
    .limit(1),
);

export const pruneStatusIdempotency = statement<[accountId: string, before: string]>(
  (accountId, before) =>
    qb
      .delete(t.statusIdempotency)
      .where(
        and(
          eq(t.statusIdempotency.accountId, accountId),
          lte(t.statusIdempotency.createdAt, before),
        ),
      ),
);

export const releaseStatusIdempotency = statement<[accountId: string, idempotencyKey: string]>(
  (accountId, idempotencyKey) =>
    qb
      .delete(t.statusIdempotency)
      .where(
        and(
          eq(t.statusIdempotency.accountId, accountId),
          eq(t.statusIdempotency.idempotencyKey, idempotencyKey),
        ),
      )
      .returning({ idempotency_key: t.statusIdempotency.idempotencyKey }),
);

export const reserveStatusIdempotency = statement<
  [accountId: string, idempotencyKey: string, now: string]
>((accountId, idempotencyKey, now) =>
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
    .returning({ idempotency_key: t.statusIdempotency.idempotencyKey }),
);
