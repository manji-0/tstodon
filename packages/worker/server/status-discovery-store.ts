import { desc, type SQL, sql } from "drizzle-orm";
import { qb } from "./db/builder";
import * as t from "./db/schema";
import { d1PrepareTyped } from "./typed-sql";
import type { LocalStatus as LocalStatusValue } from "@tstodon/domain";
import type { Result } from "neverthrow";
import { z } from "zod";
import { nowIso } from "./clock";
import { parseRows, type RepositoryError, runD1 } from "./d1";
import { suppressedAccountIds } from "./block-mute-store";
import { hashtagUses } from "./hashtags";
import { hydrateStatusRows, STATUS_PAGE_SELECT, statusSelect } from "./status-store";
import {
  cursorFragment,
  MODERATED_ACCOUNTS_SQL,
  SEARCHABLE_ACCOUNTS_SQL,
  type StatusCursor,
  WITH_MEDIA_SQL,
} from "./status-timeline-store";

/** Additional tag constraints on a tag timeline (`any[]`/`all[]`/`none[]`). */
export type TagStatusFilters = Readonly<{
  any: ReadonlyArray<string>;
  all: ReadonlyArray<string>;
  none: ReadonlyArray<string>;
  onlyMedia: boolean;
}>;

/**
 * Does `text` carry the primary tag and the `any`/`all`/`none` constraints?
 * Used for remote statuses, whose tags are matched from their stored HTML.
 */
export const matchesTagFilters = (
  present: ReadonlySet<string>,
  tag: string,
  filters: TagStatusFilters,
): boolean => {
  const primary = tag.replace(/^#/, "").toLowerCase();
  if (!present.has(primary)) {
    return false;
  }
  const has = (value: string): boolean => present.has(value.toLowerCase());
  if (filters.any.length > 0 && !filters.any.some(has)) {
    return false;
  }
  if (!filters.all.every(has)) {
    return false;
  }
  return !filters.none.some(has);
};

/** Public local notes tagged `tag`, without the authors `viewerId` must not see. */
export const listTagStatuses = async (
  db: D1Database,
  viewerId: string | undefined,
  tag: string,
  limit: number,
  cursor: StatusCursor = {},
  filters: TagStatusFilters = { any: [], all: [], none: [], onlyMedia: false },
): Promise<Result<LocalStatusValue[], RepositoryError>> =>
  runD1(async () => {
    // Walk the tag index, newest first, and look each status up: driving from
    // `statuses` read the whole table whenever a tag had fewer posts than the
    // page (every row read is billed).
    const { where, order } = cursorFragment(cursor, sql`tag_index.status_id`);
    const tagged = (value: string): SQL =>
      sql`EXISTS (SELECT 1 FROM local_status_tags t WHERE t.status_id = statuses.id AND t.tag = ${value})`;
    const anyTags = sql.join(
      filters.any.map((value) => sql`${value}`),
      sql`, `,
    );
    const any =
      filters.any.length === 0
        ? sql``
        : sql` AND EXISTS (SELECT 1 FROM local_status_tags t WHERE t.status_id = statuses.id AND t.tag IN (${anyTags}))`;
    const all = sql.join(
      filters.all.map((value) => sql` AND ${tagged(value)}`),
      sql``,
    );
    const none = sql.join(
      filters.none.map((value) => sql` AND NOT ${tagged(value)}`),
      sql``,
    );
    const onlyMedia = filters.onlyMedia ? sql` ${WITH_MEDIA_SQL}` : sql``;
    const statement = sql`SELECT ${STATUS_PAGE_SELECT} FROM local_status_tags tag_index
         CROSS JOIN statuses ON statuses.id = tag_index.status_id
         WHERE tag_index.tag = ${tag} AND kind = 'LocalNote' AND visibility = 'public' ${MODERATED_ACCOUNTS_SQL}
           AND account_id NOT IN ${suppressedAccountIds(viewerId ?? "", nowIso())}
           ${any}${all}${none}${onlyMedia}
         ${where} ${order} LIMIT ${limit}`;
    const { results } = await d1PrepareTyped(db, statement).all();
    return hydrateStatusRows(db, results ?? []);
  });

/** Public local notes whose preview card was unfurled from `url` (the link timeline). */
export const listLinkStatuses = async (
  db: D1Database,
  viewerId: string | undefined,
  url: string,
  limit: number,
  cursor: StatusCursor = {},
): Promise<Result<LocalStatusValue[], RepositoryError>> =>
  runD1(async () => {
    const { where, order } = cursorFragment(cursor);
    const { results } = await d1PrepareTyped(
      db,
      sql`SELECT ${STATUS_PAGE_SELECT} FROM statuses
         WHERE card_url = ${url} AND kind = 'LocalNote' AND visibility = 'public' ${MODERATED_ACCOUNTS_SQL}
         AND account_id NOT IN ${suppressedAccountIds(viewerId ?? "", nowIso())}
         ${where} ${order} LIMIT ${limit}`,
    ).all();
    return hydrateStatusRows(db, results ?? []);
  });

const ContentTextRow = z.object({ content_text: z.string() });
const StatusWeekRow = z.object({ week: z.string(), statuses: z.number() });
const RegistrationWeekRow = z.object({ week: z.string(), registrations: z.number() });

export const listTrendingTags = async (
  db: D1Database,
  limit: number,
  options: Readonly<{ excluded?: ReadonlySet<string>; offset?: number }> = {},
): Promise<Result<ReadonlyArray<{ name: string; uses: number }>, RepositoryError>> =>
  runD1(async () => {
    const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const { results } = await d1PrepareTyped(
      db,
      sql`SELECT content_text FROM statuses
         WHERE kind = 'LocalNote' AND visibility = 'public' ${MODERATED_ACCOUNTS_SQL} ${SEARCHABLE_ACCOUNTS_SQL} AND created_at >= ${since}
         ORDER BY id DESC LIMIT 500`,
    ).all();
    const counts = hashtagUses(parseRows(ContentTextRow, results).map((row) => row.content_text));
    const offset = options.offset ?? 0;
    return [...counts.entries()]
      .filter(([name]) => !options.excluded?.has(name))
      .map(([name, uses]) => ({ name, uses }))
      .toSorted((a, b) => b.uses - a.uses || a.name.localeCompare(b.name))
      .slice(offset, offset + limit);
  });

export const listTrendingStatuses = async (
  db: D1Database,
  limit: number,
  options: Readonly<{ includeRejected?: boolean; offset?: number }> = {},
): Promise<Result<LocalStatusValue[], RepositoryError>> =>
  runD1(async () => {
    const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
    const rejected = options.includeRejected
      ? sql``
      : sql`AND statuses.id NOT IN (SELECT target FROM trend_reviews WHERE kind = 'Status' AND state = 'Rejected')`;
    const { results } = await d1PrepareTyped(
      db,
      sql`SELECT ${statusSelect},
            (SELECT COUNT(*) FROM favourites f WHERE f.local_status_id = statuses.id) AS favourite_count,
            (SELECT COUNT(*) FROM statuses r WHERE r.reblog_of_id = statuses.id) AS reblog_count
         FROM statuses
         WHERE kind = 'LocalNote' AND visibility = 'public' ${MODERATED_ACCOUNTS_SQL} ${SEARCHABLE_ACCOUNTS_SQL} AND created_at >= ${since}
           ${rejected}
         ORDER BY (favourite_count + reblog_count) DESC, id DESC
         LIMIT ${limit} OFFSET ${options.offset ?? 0}`,
    ).all();
    return hydrateStatusRows(db, results ?? []);
  });

/** Weekly status and registration counts; `week` is the Monday 00:00 UTC as UNIX seconds. */
export const listWeeklyStatusActivity = async (
  db: D1Database,
  weeks: number,
): Promise<
  Result<ReadonlyArray<{ week: string; statuses: number; registrations: number }>, RepositoryError>
> =>
  runD1(async () => {
    const { results: statusRows } = await d1PrepareTyped(
      db,
      qb
        .select({
          week: sql`strftime('%s', date(${t.statuses.createdAt}, '-6 days', 'weekday 1'))`.as(
            "week",
          ),
          statuses: sql`COUNT(*)`.as("statuses"),
        })
        .from(t.statuses)
        .where(sql`${t.statuses.createdAt} >= datetime('now', ${`-${weeks * 7} days`})`)
        .groupBy(sql`week`)
        .orderBy(desc(sql`week`))
        .limit(weeks),
    ).all();
    const { results: registrationRows } = await d1PrepareTyped(
      db,
      qb
        .select({
          week: sql`strftime('%s', date(${t.accounts.createdAt}, '-6 days', 'weekday 1'))`.as(
            "week",
          ),
          registrations: sql`COUNT(*)`.as("registrations"),
        })
        .from(t.accounts)
        .where(sql`${t.accounts.createdAt} >= datetime('now', ${`-${weeks * 7} days`})`)
        .groupBy(sql`week`),
    ).all();
    const registrations = new Map(
      parseRows(RegistrationWeekRow, registrationRows).map((row) => [
        row.week,
        Number(row.registrations),
      ]),
    );
    return parseRows(StatusWeekRow, statusRows).map((row) => ({
      week: row.week,
      statuses: Number(row.statuses),
      registrations: registrations.get(row.week) ?? 0,
    }));
  });
