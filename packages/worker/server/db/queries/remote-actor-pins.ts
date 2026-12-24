import { and, eq, sql } from "drizzle-orm";
import { qb, statement } from "../builder";
import * as t from "../schema";

/**
 * A new pin goes first, as Mastodon lists the newest pin first.
 */
export const addRemoteActorPin = statement<[actorUri: string, statusId: string]>(
  (actorUri, statusId) =>
    qb
      .insert(t.remoteActorPins)
      .values({
        actorUri: actorUri,
        statusId: statusId,
        position: sql`(SELECT COALESCE(MIN(position), 0) - 1 FROM remote_actor_pins WHERE actor_uri = ${actorUri})`,
      })
      .onConflictDoNothing({ target: [t.remoteActorPins.actorUri, t.remoteActorPins.statusId] }),
);

export const deleteRemoteActorPinByObjectUri = statement<[actorUri: string, objectUri: string]>(
  (actorUri, objectUri) =>
    qb
      .delete(t.remoteActorPins)
      .where(
        and(
          eq(t.remoteActorPins.actorUri, actorUri),
          sql`${t.remoteActorPins.statusId} IN (SELECT id FROM remote_statuses WHERE object_uri = ${objectUri} AND actor_uri = ${actorUri})`,
        ),
      ),
);

export const deleteRemoteActorPins = statement<[actorUri: string]>((actorUri) =>
  qb.delete(t.remoteActorPins).where(eq(t.remoteActorPins.actorUri, actorUri)),
);

export const insertRemoteActorPin = statement<
  [actorUri: string, statusId: string, position: number]
>(
  (actorUri, statusId, position) =>
    sql`INSERT OR IGNORE INTO ${t.remoteActorPins} (actor_uri, status_id, position) VALUES (${actorUri}, ${statusId}, ${position})`,
);

/**
 * None when the viewer blocks the actor's account domain or the instance suspends it or the actor URI's host,
 * or a domain above either (a viewer of '' blocks none; the viewer's block names its exact domain).
 */
export const listRemoteActorPinnedStatuses = statement<
  [actorUri: string, viewerId: string, excludeReplies: number, onlyMedia: number, tagged: string]
>(
  (
    actorUri,
    viewerId,
    excludeReplies,
    onlyMedia,
    tagged,
  ) => sql`SELECT s.id, s.actor_uri, s.object_uri, s.url, s.content_html, s.spoiler_text, s.visibility, s.sensitive, s.language, s.published_at, s.edited_at, s.media_json, s.card_json, s.poll_json, s.quote_policy_json
FROM ${t.remoteActorPins} p
-- CROSS JOIN keeps the actor's pins as the outer loop; without table statistics the planner
-- would otherwise walk idx_remote_statuses_visibility_id over every public status.
CROSS JOIN ${t.remoteStatuses} s ON s.id = p.status_id
WHERE p.actor_uri = ${actorUri} AND s.visibility IN ('public', 'unlisted')
  AND s.actor_uri NOT IN (
    SELECT actor_uri FROM ${t.remoteActors}
    WHERE host IN (SELECT lower(domain) FROM ${t.accountDomainBlocks} WHERE account_id = ${viewerId})
      OR uri_host IN (SELECT lower(domain) FROM ${t.accountDomainBlocks} WHERE account_id = ${viewerId})
  )
  AND NOT EXISTS (
    SELECT 1 FROM ${t.remoteActorRules} x
    WHERE x.actor_uri = s.actor_uri AND x.severity = 'suspend'
  )
  -- The profile's other filters, as \`AccountStatusesFilter\` applies them to pins.
  AND (${excludeReplies} = 0 OR s.in_reply_to_uri IS NULL OR s.in_reply_to_actor_uri = s.actor_uri)
  AND (${onlyMedia} = 0 OR s.media_json NOT IN ('[]', ''))
  AND (${tagged} = '' OR EXISTS (
    SELECT 1 FROM ${t.remoteStatusTags} t WHERE t.status_id = s.id AND t.tag = ${tagged}
  ))
ORDER BY p.position ASC`,
);

/**
 * Keep the actor's first `keep` pins and drop the rest.
 */
export const trimRemoteActorPins = statement<[actorUri: string, keep: number]>((actorUri, keep) =>
  qb.delete(t.remoteActorPins).where(
    and(
      eq(t.remoteActorPins.actorUri, actorUri),
      sql`${t.remoteActorPins.statusId} NOT IN (
    SELECT status_id FROM remote_actor_pins WHERE actor_uri = ${actorUri} ORDER BY position ASC LIMIT ${keep}
  )`,
    ),
  ),
);
