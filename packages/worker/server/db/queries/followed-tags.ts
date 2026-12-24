import { and, asc, desc, eq, sql } from "drizzle-orm";
import { qb, statement } from "../builder";
import * as t from "../schema";

export const followTag = statement<[accountId: string, tagName: string, createdAt: string]>(
  (accountId, tagName, createdAt) =>
    qb
      .insert(t.followedTags)
      .values({ accountId: accountId, tagName: tagName, createdAt: createdAt })
      .onConflictDoNothing({ target: [t.followedTags.accountId, t.followedTags.tagName] }),
);

export const isTagFollowed = statement<[accountId: string, tagName: string]>((accountId, tagName) =>
  qb
    .select({ tag_name: t.followedTags.tagName })
    .from(t.followedTags)
    .where(and(eq(t.followedTags.accountId, accountId), eq(t.followedTags.tagName, tagName)))
    .limit(1),
);

export const listFollowedTags = statement<[accountId: string]>((accountId) =>
  qb
    .select({ tag_name: t.followedTags.tagName })
    .from(t.followedTags)
    .where(eq(t.followedTags.accountId, accountId))
    .orderBy(desc(t.followedTags.createdAt), asc(t.followedTags.tagName)),
);

export const pageFollowedTags = statement<
  [accountId: string, maxId: string, sinceId: string, limit: number]
>(
  (accountId, maxId, sinceId, limit) => sql`SELECT id, tag_name FROM ${t.followedTags}
WHERE account_id = ${accountId}
  AND id > ${sinceId}
  -- X'FF' is a BLOB, which sorts after every TEXT id: no max_id, no upper bound.
  AND id < COALESCE(NULLIF(${maxId}, ''), X'FF')
ORDER BY id DESC
LIMIT ${limit}`,
);

export const unfollowTag = statement<[accountId: string, tagName: string]>((accountId, tagName) =>
  qb
    .delete(t.followedTags)
    .where(and(eq(t.followedTags.accountId, accountId), eq(t.followedTags.tagName, tagName)))
    .returning({ tag_name: t.followedTags.tagName }),
);
