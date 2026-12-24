import { and, desc, eq, gte } from "drizzle-orm";
import { literal, qb } from "./db/builder";
import * as t from "./db/schema";
import { z } from "zod";
import { extractHashtags, InstanceLimits, normalizeHashtag } from "@tstodon/core";
import { err, ok, type Result } from "neverthrow";
import { nowIso } from "./clock";
import { parseRows, runD1, runD1Batch, type RepositoryError } from "./d1";
import {
  countFeaturedTags as countFeaturedTagsSql,
  featureTag as featureTagSql,
  isTagFeatured as isTagFeaturedSql,
  listFeaturedTags as listFeaturedTagsSql,
  unfeatureTag as unfeatureTagSql,
} from "./db/queries/featured-tags";
import {
  followTag as followTagSql,
  isTagFollowed as isTagFollowedSql,
  listFollowedTags as listFollowedTagsSql,
  pageFollowedTags as pageFollowedTagsSql,
  unfollowTag as unfollowTagSql,
} from "./db/queries/followed-tags";
import { countAccountTagUses as countAccountTagUsesSql } from "./db/queries/local-status-tags";
import { searchTags as searchTagsSql } from "./db/queries/tags";
import { hashtagUses, recordTagNames } from "./hashtags";
import type { MaxIdCursor } from "./id-cursor";
import { d1PrepareTyped, queryTyped } from "./typed-sql";

const TagNameRow = z.object({ tag_name: z.string() });
const IdTagNameRow = z.object({ id: z.string(), tag_name: z.string() });
const CountRow = z.object({ count: z.union([z.number(), z.bigint()]) });
const CountLastStatusAtRow = z.object({
  count: z.union([z.number(), z.bigint()]),
  last_status_at: z.string().nullable(),
});

export type TagHistoryEntry = Readonly<{ day: string; uses: string; accounts: string }>;

/** Mastodon's `FeaturedTag::LIMIT`, shared with the instance document. */
export const FEATURED_TAG_LIMIT = InstanceLimits.account.maxFeaturedTags;

const TAG_HISTORY_DAYS = 7;
const SECONDS_PER_DAY = 86_400;

const ContentTextRow = z.object({ content_text: z.string() });
const StatusUseRow = z.object({
  content_text: z.string(),
  created_at: z.string(),
  account_id: z.string(),
});
const NameRow = z.object({ name: z.string() });

/**
 * Stored tags whose name starts with the term, as Mastodon's `Tag.search_for`:
 * shortest first, then by name, paged by `limit` and `offset`. A term with no
 * tag characters (`#`, `!!!`) finds none, where Mastodon lists every tag.
 */
export const searchTags = async (
  db: D1Database,
  term: string,
  limit: number,
  offset: number,
): Promise<Result<string[], RepositoryError>> => {
  const prefix = normalizeHashtag(term);
  if (prefix.length === 0) {
    return ok([]);
  }
  return runD1(async () => {
    const rows = await queryTyped(db, searchTagsSql(prefix, limit, offset), NameRow);
    return rows.map((row) => row.name);
  });
};

export const followTag = async (
  db: D1Database,
  accountId: string,
  tag: string,
): Promise<Result<void, RepositoryError>> =>
  // As Mastodon's `Tag.find_or_create_by_names`, the tag exists from now on.
  (
    await runD1Batch(db, [
      d1PrepareTyped(db, followTagSql(accountId, tag, nowIso())),
      ...recordTagNames(db, [tag]),
    ])
  ).map(() => undefined);

export const unfollowTag = async (
  db: D1Database,
  accountId: string,
  tag: string,
): Promise<Result<boolean, RepositoryError>> =>
  runD1(async () => (await queryTyped(db, unfollowTagSql(accountId, tag), TagNameRow)).length > 0);

export const isTagFollowed = async (
  db: D1Database,
  accountId: string,
  tag: string,
): Promise<Result<boolean, RepositoryError>> =>
  runD1(async () => {
    const rows = await queryTyped(db, isTagFollowedSql(accountId, tag), TagNameRow);
    return rows.length > 0;
  });

/** A page of the account's followed tags, newest follow first: each follow's row id and tag. */
export const pageFollowedTags = async (
  db: D1Database,
  accountId: string,
  limit: number,
  cursor: MaxIdCursor = {},
): Promise<Result<ReadonlyArray<Readonly<{ id: string; tag: string }>>, RepositoryError>> =>
  runD1(async () => {
    const rows = await queryTyped(
      db,
      pageFollowedTagsSql(accountId, cursor.maxId ?? "", cursor.sinceId ?? "", limit),
      IdTagNameRow,
    );
    return rows.map((row) => ({ id: row.id, tag: row.tag_name }));
  });

export const listFollowedTags = async (
  db: D1Database,
  accountId: string,
): Promise<Result<string[], RepositoryError>> =>
  runD1(async () => {
    const rows = await queryTyped(db, listFollowedTagsSql(accountId), TagNameRow);
    return rows.map((row) => row.tag_name);
  });

export const featureTag = async (
  db: D1Database,
  accountId: string,
  tag: string,
): Promise<Result<void, RepositoryError>> =>
  // As Mastodon's `Tag.find_or_create_by_names`, the tag exists from now on.
  (
    await runD1Batch(db, [
      d1PrepareTyped(db, featureTagSql(accountId, tag, nowIso())),
      ...recordTagNames(db, [tag]),
    ])
  ).map(() => undefined);

export const unfeatureTag = async (
  db: D1Database,
  accountId: string,
  tag: string,
): Promise<Result<boolean, RepositoryError>> =>
  runD1(async () => (await queryTyped(db, unfeatureTagSql(accountId, tag), TagNameRow)).length > 0);

export const isTagFeatured = async (
  db: D1Database,
  accountId: string,
  tag: string,
): Promise<Result<boolean, RepositoryError>> =>
  runD1(async () => {
    const rows = await queryTyped(db, isTagFeaturedSql(accountId, tag), TagNameRow);
    return rows.length > 0;
  });

export const listFeaturedTags = async (
  db: D1Database,
  accountId: string,
): Promise<Result<string[], RepositoryError>> =>
  runD1(async () => {
    const rows = await queryTyped(db, listFeaturedTagsSql(accountId), TagNameRow);
    return rows.map((row) => row.tag_name);
  });

export const countFeaturedTags = async (
  db: D1Database,
  accountId: string,
): Promise<Result<number, RepositoryError>> =>
  runD1(async () => {
    const rows = await queryTyped(db, countFeaturedTagsSql(accountId), CountRow);
    return Number(rows[0]?.count ?? 0);
  });

/** Public status count and last use of a tag by one account. */
export const accountTagUses = async (
  db: D1Database,
  accountId: string,
  tag: string,
): Promise<Result<{ count: number; lastStatusAt: string | null }, RepositoryError>> =>
  runD1(async () => {
    const rows = await queryTyped(db, countAccountTagUsesSql(accountId, tag), CountLastStatusAtRow);
    const row = rows[0];
    return { count: Number(row?.count ?? 0), lastStatusAt: row?.last_status_at ?? null };
  });

/**
 * Each tag's history: one entry per UTC day for the last week, newest first,
 * zero-filled. All tags share one scan of the week's recent public statuses.
 */
export const tagDailyHistories = async (
  db: D1Database,
  tags: ReadonlyArray<string>,
): Promise<Result<ReadonlyMap<string, TagHistoryEntry[]>, RepositoryError>> =>
  runD1(async () => {
    const wanted = new Set(tags);
    if (wanted.size === 0) {
      return new Map<string, TagHistoryEntry[]>();
    }
    const since = new Date(Date.now() - TAG_HISTORY_DAYS * SECONDS_PER_DAY * 1000).toISOString();
    const { results } = await d1PrepareTyped(
      db,
      qb
        .select({
          content_text: t.statuses.contentText,
          created_at: t.statuses.createdAt,
          account_id: t.statuses.accountId,
        })
        .from(t.statuses)
        .where(
          and(
            eq(t.statuses.kind, literal("LocalNote")),
            eq(t.statuses.visibility, literal("public")),
            gte(t.statuses.createdAt, since),
          ),
        )
        .orderBy(desc(t.statuses.id))
        .limit(1000),
    ).all();
    // Keyed by tag, then by UTC day (epoch seconds).
    const uses = new Map<string, Map<string, number>>();
    const accounts = new Map<string, Map<string, Set<string>>>();
    for (const row of parseRows(StatusUseRow, results)) {
      const day = Math.floor(Date.parse(row.created_at) / 1000 / SECONDS_PER_DAY) * SECONDS_PER_DAY;
      if (!Number.isFinite(day)) {
        continue;
      }
      const key = String(day);
      for (const tag of new Set(extractHashtags(row.content_text))) {
        if (!wanted.has(tag)) {
          continue;
        }
        const tagUses = uses.get(tag) ?? new Map<string, number>();
        tagUses.set(key, (tagUses.get(key) ?? 0) + 1);
        uses.set(tag, tagUses);
        const tagAccounts = accounts.get(tag) ?? new Map<string, Set<string>>();
        const seen = tagAccounts.get(key) ?? new Set<string>();
        seen.add(row.account_id);
        tagAccounts.set(key, seen);
        accounts.set(tag, tagAccounts);
      }
    }
    const days = tagHistoryDays();
    return new Map(
      [...wanted].map((tag): [string, TagHistoryEntry[]] => [
        tag,
        days.map((day) => ({
          day,
          uses: String(uses.get(tag)?.get(day) ?? 0),
          accounts: String(accounts.get(tag)?.get(day)?.size ?? 0),
        })),
      ]),
    );
  });

/** The days a tag's history covers, newest first, as Unix-second strings. */
const tagHistoryDays = (): string[] => {
  const today = Math.floor(Date.now() / 1000 / SECONDS_PER_DAY) * SECONDS_PER_DAY;
  return Array.from({ length: TAG_HISTORY_DAYS }, (_, offset) =>
    String(today - offset * SECONDS_PER_DAY),
  );
};

/** A history of no uses over the days {@link tagDailyHistories} covers. */
export const emptyTagHistory = (): TagHistoryEntry[] =>
  tagHistoryDays().map((day) => ({ day, uses: "0", accounts: "0" }));

/** {@link tagDailyHistories} for a single tag. */
export const tagDailyHistory = async (
  db: D1Database,
  tag: string,
): Promise<Result<TagHistoryEntry[], RepositoryError>> =>
  (await tagDailyHistories(db, [tag])).map((histories) => histories.get(tag) ?? []);

/** Tags the account has used publicly but has not featured yet. */
export const featuredTagSuggestions = async (
  db: D1Database,
  accountId: string,
  limit: number,
): Promise<Result<string[], RepositoryError>> => {
  const featured = await listFeaturedTags(db, accountId);
  if (featured.isErr()) {
    return err(featured.error);
  }
  const featuredSet = new Set(featured.value);
  const used = await runD1(async () => {
    const { results } = await d1PrepareTyped(
      db,
      qb
        .select({ content_text: t.statuses.contentText })
        .from(t.statuses)
        .where(
          and(
            eq(t.statuses.accountId, accountId),
            eq(t.statuses.kind, literal("LocalNote")),
            eq(t.statuses.visibility, literal("public")),
          ),
        )
        .orderBy(desc(t.statuses.id))
        .limit(200),
    ).all();
    const counts = hashtagUses(parseRows(ContentTextRow, results).map((row) => row.content_text));
    return [...counts.entries()]
      .toSorted((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
      .map(([tag]) => tag);
  });
  if (used.isErr()) {
    return err(used.error);
  }
  return ok(used.value.filter((tag) => !featuredSet.has(tag)).slice(0, limit));
};
