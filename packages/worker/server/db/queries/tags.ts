import { and, asc, eq, gte, ne, or, sql } from "drizzle-orm";
import { inJsonList, literal, qb } from "../builder";
import * as t from "../schema";

export const findTagModeration = (name: string) =>
  qb
    .select({
      name: t.tags.name,
      usable: t.tags.usable,
      listable: t.tags.listable,
      display_name: t.tags.displayName,
    })
    .from(t.tags)
    .where(eq(t.tags.name, name))
    .limit(1);

export const insertTagNames = (namesJson: string) =>
  sql`INSERT OR IGNORE INTO ${t.tags} (name) SELECT value FROM json_each(${namesJson})`;

/**
 * Stores the tag names of a page of remote statuses for hashtag search:
 * `entriesJson` is `[[statusId, [tag, ...]], ...]`, the statuses anyone can
 * read. Only a status still `tags_indexed = 0` counts (see
 * `deleteUnindexedRemoteStatusTags`).
 */
export const insertUnindexedRemoteTagNames = (
  entriesJson: string,
) => sql`INSERT OR IGNORE INTO ${t.tags} (name)
SELECT DISTINCT t.value
FROM json_each(${entriesJson}) e
JOIN ${t.remoteStatuses} s
  ON s.id = json_extract(e.value, '$[0]') AND s.tags_indexed = 0
JOIN json_each(json_extract(e.value, '$[1]')) t`;

/**
 * Tags an admin made unusable or unlisted: they leave search and trends.
 */
export const listRestrictedTagNames = () =>
  qb
    .select({ name: t.tags.name })
    .from(t.tags)
    .where(or(eq(t.tags.usable, literal(0)), eq(t.tags.listable, literal(0))));

export const listTagModerationsByNamesJson = (namesJson: string) =>
  qb
    .select({
      name: t.tags.name,
      usable: t.tags.usable,
      listable: t.tags.listable,
      display_name: t.tags.displayName,
    })
    .from(t.tags)
    .where(inJsonList(t.tags.name, namesJson));

/**
 * Names that start with `prefix`, as a range on the primary key: U+10FFFF
 * sorts after every character a name can hold. A tag an admin made unusable
 * or unlisted is not offered.
 */
export const searchTags = (prefix: string, limit: number, offset: number) =>
  qb
    .select({ name: t.tags.name })
    .from(t.tags)
    .where(
      and(
        gte(t.tags.name, prefix),
        sql`${t.tags.name} < ${prefix} || char(1114111)`,
        ne(t.tags.usable, literal(0)),
        ne(t.tags.listable, literal(0)),
      ),
    )
    .orderBy(asc(sql`length(${t.tags.name})`), asc(t.tags.name))
    .limit(limit)
    .offset(offset);

export const updateTagModeration = (
  name: string,
  usable: number,
  listable: number,
  displayName: string,
) =>
  qb
    .update(t.tags)
    .set({ usable: usable, listable: listable, displayName: sql`NULLIF(${displayName}, '')` })
    .where(eq(t.tags.name, name));
