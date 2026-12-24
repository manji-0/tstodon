import { and, asc, eq, sql } from "drizzle-orm";
import { qb, statement } from "../builder";
import * as t from "../schema";

export const deleteFilterStatusById = statement<[accountId: string, id: string]>((accountId, id) =>
  qb
    .delete(t.filterStatuses)
    .where(
      and(
        eq(t.filterStatuses.id, id),
        sql`${t.filterStatuses.filterId} IN (SELECT id FROM filters WHERE account_id = ${accountId})`,
      ),
    )
    .returning({ id: t.filterStatuses.id }),
);

export const findFilterStatusById = statement<[accountId: string, id: string]>((accountId, id) =>
  qb
    .select({ id: t.filterStatuses.id, status_id: t.filterStatuses.statusId })
    .from(t.filterStatuses)
    .innerJoin(t.filters, eq(t.filters.id, t.filterStatuses.filterId))
    .where(and(eq(t.filters.accountId, accountId), eq(t.filterStatuses.id, id))),
);

export const insertFilterStatus = statement<
  [id: string, filterId: string, statusId: string, createdAt: string]
>((id, filterId, statusId, createdAt) =>
  qb
    .insert(t.filterStatuses)
    .values({ id: id, filterId: filterId, statusId: statusId, createdAt: createdAt })
    .onConflictDoUpdate({
      target: [t.filterStatuses.filterId, t.filterStatuses.statusId],
      set: { filterId: sql`excluded.filter_id` },
    })
    .returning({ id: t.filterStatuses.id, status_id: t.filterStatuses.statusId }),
);

/**
 * Every status the account's filters are narrowed to, each filter's in `listFilterStatuses` order.
 */
export const listAccountFilterStatuses = statement<[accountId: string]>((accountId) =>
  qb
    .select({
      filter_id: t.filterStatuses.filterId,
      id: t.filterStatuses.id,
      status_id: t.filterStatuses.statusId,
    })
    .from(t.filterStatuses)
    .innerJoin(t.filters, eq(t.filters.id, t.filterStatuses.filterId))
    .where(eq(t.filters.accountId, accountId))
    .orderBy(asc(t.filterStatuses.createdAt), asc(t.filterStatuses.id)),
);

export const listFilterStatuses = statement<[filterId: string]>((filterId) =>
  qb
    .select({ id: t.filterStatuses.id, status_id: t.filterStatuses.statusId })
    .from(t.filterStatuses)
    .where(eq(t.filterStatuses.filterId, filterId))
    .orderBy(asc(t.filterStatuses.createdAt), asc(t.filterStatuses.id)),
);
