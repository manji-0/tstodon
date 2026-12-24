import { and, eq, sql } from "drizzle-orm";
import { qb, statement } from "../builder";
import * as t from "../schema";

export const deleteListMember = statement<[listId: string, memberAccountId: string]>(
  (listId, memberAccountId) =>
    qb
      .delete(t.accountListMembers)
      .where(
        and(
          eq(t.accountListMembers.listId, listId),
          eq(t.accountListMembers.memberAccountId, memberAccountId),
        ),
      ),
);

export const insertListMember = statement<
  [listId: string, memberAccountId: string, createdAt: string]
>(
  (
    listId,
    memberAccountId,
    createdAt,
  ) => sql`INSERT OR IGNORE INTO ${t.accountListMembers} (list_id, member_account_id, created_at)
VALUES (${listId}, ${memberAccountId}, ${createdAt})`,
);

/**
 * A member's cursor is its account id when local, as Mastodon pages a list's
 * accounts by account id, and its outbound follow id when remote: an `r_…`
 * account id does not sort by age.
 */
export const listListMembers = statement<
  [listId: string, maxId: string, sinceId: string, limit: number]
>(
  (
    listId,
    maxId,
    sinceId,
    limit,
  ) => sql`SELECT 'LocalAccount' AS kind, member_account_id AS member, member_account_id AS cursor
FROM ${t.accountListMembers}
WHERE list_id = ${listId}
  AND member_account_id > ${sinceId}
  -- X'FF' is a BLOB, which sorts after every TEXT id: no max_id, no upper bound.
  AND member_account_id < COALESCE(NULLIF(${maxId}, ''), X'FF')
UNION ALL
SELECT 'RemoteActor' AS kind, f.actor_uri AS member, m.outbound_follow_id AS cursor
FROM ${t.accountListRemoteMembers} m
JOIN ${t.outboundFollows} f ON f.id = m.outbound_follow_id
WHERE m.list_id = ${listId}
  AND m.outbound_follow_id > ${sinceId}
  AND m.outbound_follow_id < COALESCE(NULLIF(${maxId}, ''), X'FF')
ORDER BY cursor DESC
LIMIT ${limit}`,
);
