import { and, eq, sql } from "drizzle-orm";
import { qb, statement } from "../builder";
import * as t from "../schema";

/**
 * A new featured hashtag goes last, as Mastodon lists them in the order they
 * were featured; one already featured keeps its place, and an actor that
 * features `limit` hashtags keeps those.
 */
export const addRemoteFeaturedTag = statement<
  [actorUri: string, tagName: string, name: string, limit: number]
>(
  (
    actorUri,
    tagName,
    name,
    limit,
  ) => sql`INSERT INTO ${t.remoteFeaturedTags} (actor_uri, tag_name, name, position)
SELECT ${actorUri}, ${tagName}, ${name}, (SELECT COALESCE(MAX(position), -1) + 1 FROM ${t.remoteFeaturedTags} WHERE actor_uri = ${actorUri})
WHERE (SELECT COUNT(*) FROM ${t.remoteFeaturedTags} WHERE actor_uri = ${actorUri}) < ${limit}
ON CONFLICT(actor_uri, tag_name) DO NOTHING`,
);

export const deleteRemoteFeaturedTag = statement<[actorUri: string, tagName: string]>(
  (actorUri, tagName) =>
    qb
      .delete(t.remoteFeaturedTags)
      .where(
        and(eq(t.remoteFeaturedTags.actorUri, actorUri), eq(t.remoteFeaturedTags.tagName, tagName)),
      ),
);

export const deleteRemoteFeaturedTags = statement<[actorUri: string]>((actorUri) =>
  qb.delete(t.remoteFeaturedTags).where(eq(t.remoteFeaturedTags.actorUri, actorUri)),
);

export const insertRemoteFeaturedTag = statement<
  [actorUri: string, tagName: string, name: string, position: number]
>(
  (actorUri, tagName, name, position) =>
    sql`INSERT OR IGNORE INTO ${t.remoteFeaturedTags} (actor_uri, tag_name, name, position) VALUES (${actorUri}, ${tagName}, ${name}, ${position})`,
);

/**
 * Each hashtag the actor features, in its order, with the number of its
 * public and unlisted posts this server holds under that tag and the newest
 * one's date, as Mastodon's `FeaturedTag#reset_data` counts its
 * `distributable_visibility` statuses. Each count reads the actor's posts,
 * not every post under the tag.
 */
export const listRemoteFeaturedTags = statement<[actorUri: string]>(
  (actorUri) => sql`SELECT f.tag_name, f.name,
  (
    SELECT COUNT(*) FROM ${t.remoteStatuses} s
    CROSS JOIN ${t.remoteStatusTags} t ON t.status_id = s.id AND t.tag = f.tag_name
    WHERE s.actor_uri = f.actor_uri AND s.visibility IN ('public', 'unlisted')
  ) AS statuses_count,
  (
    SELECT MAX(s.published_at) FROM ${t.remoteStatuses} s
    CROSS JOIN ${t.remoteStatusTags} t ON t.status_id = s.id AND t.tag = f.tag_name
    WHERE s.actor_uri = f.actor_uri AND s.visibility IN ('public', 'unlisted')
  ) AS last_status_at
FROM ${t.remoteFeaturedTags} f
WHERE f.actor_uri = ${actorUri}
ORDER BY f.position ASC`,
);
