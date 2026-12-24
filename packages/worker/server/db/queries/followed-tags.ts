import { and, asc, desc, eq, sql } from "drizzle-orm";
import { qb } from "../builder";
import * as t from "../schema";

export const followTag = (accountId: string, tagName: string, createdAt: string) =>
  qb
    .insert(t.followedTags)
    .values({ accountId: accountId, tagName: tagName, createdAt: createdAt })
    .onConflictDoNothing({ target: [t.followedTags.accountId, t.followedTags.tagName] });

export const isTagFollowed = (accountId: string, tagName: string) =>
  qb
    .select({ tag_name: t.followedTags.tagName })
    .from(t.followedTags)
    .where(and(eq(t.followedTags.accountId, accountId), eq(t.followedTags.tagName, tagName)))
    .limit(1);

export const listFollowedTags = (accountId: string) =>
  qb
    .select({ tag_name: t.followedTags.tagName })
    .from(t.followedTags)
    .where(eq(t.followedTags.accountId, accountId))
    .orderBy(desc(t.followedTags.createdAt), asc(t.followedTags.tagName));

export const pageFollowedTags = (
  accountId: string,
  maxId: string,
  sinceId: string,
  limit: number,
) => sql`SELECT id, tag_name FROM ${t.followedTags}
WHERE account_id = ${accountId}
  AND id > ${sinceId}
  -- X'FF' is a BLOB, which sorts after every TEXT id: no max_id, no upper bound.
  AND id < COALESCE(NULLIF(${maxId}, ''), X'FF')
ORDER BY id DESC
LIMIT ${limit}`;

export const unfollowTag = (accountId: string, tagName: string) =>
  qb
    .delete(t.followedTags)
    .where(and(eq(t.followedTags.accountId, accountId), eq(t.followedTags.tagName, tagName)))
    .returning({ tag_name: t.followedTags.tagName });
