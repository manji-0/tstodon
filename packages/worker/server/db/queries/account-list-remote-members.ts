import { and, eq, sql } from "drizzle-orm";
import { qb, statement } from "../builder";
import * as t from "../schema";

export const deleteListRemoteMember = statement<[listId: string, actorUri: string]>(
  (listId, actorUri) =>
    qb
      .delete(t.accountListRemoteMembers)
      .where(
        and(
          eq(t.accountListRemoteMembers.listId, listId),
          sql`${t.accountListRemoteMembers.outboundFollowId} IN (SELECT id FROM outbound_follows WHERE actor_uri = ${actorUri})`,
        ),
      ),
);

export const insertListRemoteMember = statement<
  [listId: string, actorUri: string, createdAt: string]
>(
  (
    listId,
    actorUri,
    createdAt,
  ) => sql`INSERT OR IGNORE INTO ${t.accountListRemoteMembers} (list_id, outbound_follow_id, created_at)
SELECT l.id, f.id, ${createdAt}
FROM ${t.accountLists} l
JOIN ${t.outboundFollows} f ON f.account_id = l.account_id
WHERE l.id = ${listId} AND f.actor_uri = ${actorUri} AND f.state = 'Accepted'`,
);

export const insertListRemoteMemberOfFollow = statement<
  [listId: string, ownerAccountId: string, actorUri: string, createdAt: string]
>(
  (
    listId,
    ownerAccountId,
    actorUri,
    createdAt,
  ) => sql`INSERT OR IGNORE INTO ${t.accountListRemoteMembers} (list_id, outbound_follow_id, created_at)
SELECT ${listId}, f.id, ${createdAt} FROM ${t.outboundFollows} f
WHERE f.account_id = ${ownerAccountId} AND f.actor_uri = ${actorUri}`,
);
