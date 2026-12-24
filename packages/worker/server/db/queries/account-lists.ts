import { and, desc, eq } from "drizzle-orm";
import { qb } from "../builder";
import * as t from "../schema";

export const createList = (
  id: string,
  accountId: string,
  title: string,
  repliesPolicy: string,
  exclusive: number,
  createdAt: string,
  updatedAt: string,
) =>
  qb.insert(t.accountLists).values({
    id: id,
    accountId: accountId,
    title: title,
    repliesPolicy: repliesPolicy,
    exclusive: exclusive,
    createdAt: createdAt,
    updatedAt: updatedAt,
  });

export const deleteList = (listId: string, accountId: string) =>
  qb
    .delete(t.accountLists)
    .where(and(eq(t.accountLists.id, listId), eq(t.accountLists.accountId, accountId)))
    .returning({ id: t.accountLists.id });

export const findListForAccount = (listId: string, accountId: string) =>
  qb
    .select({
      id: t.accountLists.id,
      account_id: t.accountLists.accountId,
      title: t.accountLists.title,
      replies_policy: t.accountLists.repliesPolicy,
      exclusive: t.accountLists.exclusive,
      created_at: t.accountLists.createdAt,
      updated_at: t.accountLists.updatedAt,
    })
    .from(t.accountLists)
    .where(and(eq(t.accountLists.id, listId), eq(t.accountLists.accountId, accountId)));

export const listListsContainingAccount = (ownerAccountId: string, memberAccountId: string) =>
  qb
    .select({
      id: t.accountLists.id,
      account_id: t.accountLists.accountId,
      title: t.accountLists.title,
      replies_policy: t.accountLists.repliesPolicy,
      exclusive: t.accountLists.exclusive,
      created_at: t.accountLists.createdAt,
      updated_at: t.accountLists.updatedAt,
    })
    .from(t.accountLists)
    .innerJoin(t.accountListMembers, eq(t.accountListMembers.listId, t.accountLists.id))
    .where(
      and(
        eq(t.accountLists.accountId, ownerAccountId),
        eq(t.accountListMembers.memberAccountId, memberAccountId),
      ),
    )
    .orderBy(desc(t.accountLists.createdAt));

export const listListsContainingRemoteActor = (ownerAccountId: string, actorUri: string) =>
  qb
    .select({
      id: t.accountLists.id,
      account_id: t.accountLists.accountId,
      title: t.accountLists.title,
      replies_policy: t.accountLists.repliesPolicy,
      exclusive: t.accountLists.exclusive,
      created_at: t.accountLists.createdAt,
      updated_at: t.accountLists.updatedAt,
    })
    .from(t.accountLists)
    .innerJoin(t.accountListRemoteMembers, eq(t.accountListRemoteMembers.listId, t.accountLists.id))
    .innerJoin(
      t.outboundFollows,
      eq(t.outboundFollows.id, t.accountListRemoteMembers.outboundFollowId),
    )
    .where(
      and(eq(t.accountLists.accountId, ownerAccountId), eq(t.outboundFollows.actorUri, actorUri)),
    )
    .orderBy(desc(t.accountLists.createdAt));

export const listListsForAccount = (accountId: string) =>
  qb
    .select({
      id: t.accountLists.id,
      account_id: t.accountLists.accountId,
      title: t.accountLists.title,
      replies_policy: t.accountLists.repliesPolicy,
      exclusive: t.accountLists.exclusive,
      created_at: t.accountLists.createdAt,
      updated_at: t.accountLists.updatedAt,
    })
    .from(t.accountLists)
    .where(eq(t.accountLists.accountId, accountId))
    .orderBy(desc(t.accountLists.createdAt));

export const updateList = (
  title: string,
  repliesPolicy: string,
  exclusive: number,
  updatedAt: string,
  listId: string,
  accountId: string,
) =>
  qb
    .update(t.accountLists)
    .set({ title: title, repliesPolicy: repliesPolicy, exclusive: exclusive, updatedAt: updatedAt })
    .where(and(eq(t.accountLists.id, listId), eq(t.accountLists.accountId, accountId)));
