import { and, asc, desc, eq, sql } from "drizzle-orm";
import { qb } from "../builder";
import * as t from "../schema";

export const countFeaturedTags = (accountId: string) =>
  qb
    .select({ count: sql`COUNT(*)`.as("count") })
    .from(t.featuredTags)
    .where(eq(t.featuredTags.accountId, accountId));

export const featureTag = (accountId: string, tagName: string, createdAt: string) =>
  qb
    .insert(t.featuredTags)
    .values({ accountId: accountId, tagName: tagName, createdAt: createdAt })
    .onConflictDoNothing({ target: [t.featuredTags.accountId, t.featuredTags.tagName] });

export const isTagFeatured = (accountId: string, tagName: string) =>
  qb
    .select({ tag_name: t.featuredTags.tagName })
    .from(t.featuredTags)
    .where(and(eq(t.featuredTags.accountId, accountId), eq(t.featuredTags.tagName, tagName)))
    .limit(1);

export const listFeaturedTags = (accountId: string) =>
  qb
    .select({ tag_name: t.featuredTags.tagName, created_at: t.featuredTags.createdAt })
    .from(t.featuredTags)
    .where(eq(t.featuredTags.accountId, accountId))
    .orderBy(desc(t.featuredTags.createdAt), asc(t.featuredTags.tagName));

export const unfeatureTag = (accountId: string, tagName: string) =>
  qb
    .delete(t.featuredTags)
    .where(and(eq(t.featuredTags.accountId, accountId), eq(t.featuredTags.tagName, tagName)))
    .returning({ tag_name: t.featuredTags.tagName });
