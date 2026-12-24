import { asc, sql } from "drizzle-orm";
import { inJsonList, qb, statement } from "../builder";
import * as t from "../schema";

/**
 * The first statement of the tag backfill's page. Like the others, it leaves
 * a status alone once `tags_indexed` is 1: a Create or Update that landed
 * after the page was read wrote the note's own tags.
 */
export const deleteUnindexedRemoteStatusTags = statement<[idsJson: string]>(
  (idsJson) => sql`DELETE FROM ${t.remoteStatusTags}
WHERE status_id IN (
  SELECT s.id FROM json_each(${idsJson}) e
  JOIN ${t.remoteStatuses} s ON s.id = e.value AND s.tags_indexed = 0
)`,
);

/**
 * Indexes a page of remote statuses under their tags in one statement:
 * `entriesJson` is `[[statusId, [tag, ...]], ...]`. Only a status still
 * `tags_indexed = 0` is written (see `deleteUnindexedRemoteStatusTags`).
 */
export const insertUnindexedRemoteStatusTags = statement<[entriesJson: string]>(
  (entriesJson) => sql`INSERT OR IGNORE INTO ${t.remoteStatusTags} (status_id, tag)
SELECT s.id, t.value
FROM json_each(${entriesJson}) e
JOIN ${t.remoteStatuses} s
  ON s.id = json_extract(e.value, '$[0]') AND s.tags_indexed = 0
JOIN json_each(json_extract(e.value, '$[1]')) t
ORDER BY e.key, t.key`,
);

export const listRemoteStatusTags = statement<[idsJson: string]>((idsJson) =>
  qb
    .select({ status_id: t.remoteStatusTags.statusId, tag: t.remoteStatusTags.tag })
    .from(t.remoteStatusTags)
    .where(inJsonList(t.remoteStatusTags.statusId, idsJson))
    .orderBy(asc(sql`rowid`)),
);
