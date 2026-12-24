import { and, eq, sql } from "drizzle-orm";
import { qb, statement } from "../builder";
import * as t from "../schema";

/**
 * Drop the keys of `actorUri` its document no longer publishes: those not in
 * $2, a JSON array of `{ keyId, type, publicKeyPem }`.
 * A suspended actor keeps its keys (`suspended_remote_actors`, migration
 * 0179), as Mastodon skips `set_fetchable_key!` for a local suspension.
 */
export const deleteRemoteActorKeysExcept = statement<[actorUri: string, keysJson: string]>(
  (actorUri, keysJson) =>
    qb
      .delete(t.remoteActorKeys)
      .where(
        and(
          eq(t.remoteActorKeys.actorUri, actorUri),
          sql`${t.remoteActorKeys.keyId} NOT IN (SELECT json_extract(value, '$.keyId') FROM json_each(${keysJson}))`,
          sql`NOT EXISTS (SELECT 1 FROM suspended_remote_actors s WHERE s.actor_uri = ${actorUri})`,
        ),
      ),
);

/**
 * A key (`remote_actor_keys`) and the cached actor that publishes it.
 */
export const findRemoteActorKey = statement<[keyId: string]>((keyId) =>
  qb
    .select({
      key_id: t.remoteActorKeys.keyId,
      type: t.remoteActorKeys.type,
      public_key_pem: t.remoteActorKeys.publicKeyPem,
      actor_uri: t.remoteActors.actorUri,
      username: t.remoteActors.username,
      domain: t.remoteActors.domain,
      inbox_uri: t.remoteActors.inboxUri,
      shared_inbox_uri: t.remoteActors.sharedInboxUri,
      display_name: t.remoteActors.displayName,
      profile_json: t.remoteActors.profileJson,
      moved_to: t.remoteActors.movedTo,
      outbox_uri: t.remoteActors.outboxUri,
      featured_uri: t.remoteActors.featuredUri,
      featured_tags_uri: t.remoteActors.featuredTagsUri,
      followers_uri: t.remoteActors.followersUri,
      following_uri: t.remoteActors.followingUri,
      fetched_at: t.remoteActors.fetchedAt,
      last_webfingered_at: t.remoteActors.lastWebfingeredAt,
    })
    .from(t.remoteActorKeys)
    .innerJoin(t.remoteActors, eq(t.remoteActors.actorUri, t.remoteActorKeys.actorUri))
    .where(eq(t.remoteActorKeys.keyId, keyId)),
);

/**
 * Store the keys in $2 (a JSON array of `{ keyId, type, publicKeyPem }`) as
 * `actorUri`'s, as Mastodon's `upsert_all(..., unique_by: :uri)`: a key id
 * another actor holds moves to `actorUri`. The caller passes only keys the
 * actor's host vouches for (`resolvePublishedKeys`).
 * A suspended actor keeps its keys (`suspended_remote_actors`, migration
 * 0179), as Mastodon skips `set_fetchable_key!` for a local suspension.
 */
export const upsertRemoteActorKeys = statement<[actorUri: string, keysJson: string]>(
  (
    actorUri,
    keysJson,
  ) => sql`INSERT INTO ${t.remoteActorKeys} (key_id, actor_uri, type, public_key_pem)
SELECT json_extract(value, '$.keyId'), ${actorUri}, json_extract(value, '$.type'), json_extract(value, '$.publicKeyPem')
FROM json_each(${keysJson})
WHERE NOT EXISTS (SELECT 1 FROM ${t.suspendedRemoteActors} s WHERE s.actor_uri = ${actorUri})
ON CONFLICT(key_id) DO UPDATE SET
  actor_uri = excluded.actor_uri,
  type = excluded.type,
  public_key_pem = excluded.public_key_pem`,
);
