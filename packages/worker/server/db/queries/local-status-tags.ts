import { and, eq, sql } from "drizzle-orm";
import { literal, qb, statement } from "../builder";
import * as t from "../schema";

export const countAccountTagUses = statement<[accountId: string, tag: string]>((accountId, tag) =>
  qb
    .select({
      count: sql`COUNT(*)`.as("count"),
      last_status_at: sql`MAX(${t.statuses.createdAt})`.as("last_status_at"),
    })
    .from(t.localStatusTags)
    .innerJoin(t.statuses, eq(t.statuses.id, t.localStatusTags.statusId))
    .where(
      and(
        eq(t.localStatusTags.tag, tag),
        eq(t.statuses.accountId, accountId),
        eq(t.statuses.kind, literal("LocalNote")),
        eq(t.statuses.visibility, literal("public")),
      ),
    ),
);

export const deleteLocalStatusTags = statement<[statusId: string, accountId: string]>(
  (statusId, accountId) =>
    qb
      .delete(t.localStatusTags)
      .where(
        and(
          eq(t.localStatusTags.statusId, statusId),
          sql`EXISTS (SELECT 1 FROM statuses s WHERE s.id = ${statusId} AND s.account_id = ${accountId})`,
        ),
      ),
);

/**
 * Indexes a local note under these tags. Nothing is written when the account
 * owns no such note, so an edit's or a backfill's batch cannot index a note
 * that is another's or was deleted meanwhile.
 */
export const insertLocalStatusTags = statement<
  [statusId: string, accountId: string, tagsJson: string]
>(
  (statusId, accountId, tagsJson) => sql`INSERT OR IGNORE INTO ${t.localStatusTags} (status_id, tag)
SELECT s.id, j.value FROM ${t.statuses} s, json_each(${tagsJson}) j
WHERE s.id = ${statusId} AND s.account_id = ${accountId} AND s.kind = 'LocalNote'`,
);
