import { and, desc, eq, gte, or, sql } from "drizzle-orm";
import { inJsonList, literal, qb, statement } from "../builder";
import * as t from "../schema";

export const authorizeRemoteFollowRequest = statement<
  [targetAccountId: string, remoteActorUri: string, acceptedAt: string]
>((targetAccountId, remoteActorUri, acceptedAt) =>
  qb
    .update(t.remoteFollows)
    .set({ remoteRequestKind: "Fulfilled", followKind: "Accepted", createdAt: sql`${acceptedAt}` })
    .where(
      and(
        eq(t.remoteFollows.targetAccountId, targetAccountId),
        eq(t.remoteFollows.remoteActorUri, remoteActorUri),
        eq(t.remoteFollows.remoteRequestKind, literal("Queued")),
      ),
    )
    .returning({ remote_actor_uri: t.remoteFollows.remoteActorUri }),
);

export const deleteRemoteFollow = statement<[remoteActorUri: string, targetAccountId: string]>(
  (remoteActorUri, targetAccountId) =>
    qb
      .delete(t.remoteFollows)
      .where(
        and(
          eq(t.remoteFollows.remoteActorUri, remoteActorUri),
          eq(t.remoteFollows.targetAccountId, targetAccountId),
        ),
      ),
);

export const deleteRemoteFollowByActivity = statement<
  [remoteActorUri: string, followActivityId: string]
>((remoteActorUri, followActivityId) =>
  qb
    .delete(t.remoteFollows)
    .where(
      and(
        eq(t.remoteFollows.remoteActorUri, remoteActorUri),
        eq(t.remoteFollows.followActivityId, followActivityId),
      ),
    ),
);

export const findPendingRemoteFollowRequest = statement<
  [targetAccountId: string, remoteActorUri: string]
>((targetAccountId, remoteActorUri) =>
  qb
    .select({ follow_activity_id: t.remoteFollows.followActivityId })
    .from(t.remoteFollows)
    .where(
      and(
        eq(t.remoteFollows.targetAccountId, targetAccountId),
        eq(t.remoteFollows.remoteActorUri, remoteActorUri),
        eq(t.remoteFollows.remoteRequestKind, literal("Queued")),
      ),
    )
    .limit(1),
);

export const findRemoteFollow = statement<[targetAccountId: string, remoteActorUri: string]>(
  (targetAccountId, remoteActorUri) =>
    qb
      .select({
        follow_activity_id: t.remoteFollows.followActivityId,
        remote_request_kind: t.remoteFollows.remoteRequestKind,
      })
      .from(t.remoteFollows)
      .where(
        and(
          eq(t.remoteFollows.targetAccountId, targetAccountId),
          eq(t.remoteFollows.remoteActorUri, remoteActorUri),
        ),
      )
      .limit(1),
);

export const findRemoteFollowsJson = statement<
  [targetAccountId: string, remoteActorUrisJson: string]
>((targetAccountId, remoteActorUrisJson) =>
  qb
    .select({
      remote_actor_uri: t.remoteFollows.remoteActorUri,
      follow_activity_id: t.remoteFollows.followActivityId,
      remote_request_kind: t.remoteFollows.remoteRequestKind,
    })
    .from(t.remoteFollows)
    .where(
      and(
        eq(t.remoteFollows.targetAccountId, targetAccountId),
        inJsonList(t.remoteFollows.remoteActorUri, remoteActorUrisJson),
      ),
    ),
);

export const listAcceptedRemoteFollowerActors = statement<
  [targetAccountId: string, actorUrisJson: string]
>((targetAccountId, actorUrisJson) =>
  qb
    .select({ remote_actor_uri: t.remoteFollows.remoteActorUri })
    .from(t.remoteFollows)
    .where(
      and(
        eq(t.remoteFollows.targetAccountId, targetAccountId),
        eq(t.remoteFollows.followKind, literal("Accepted")),
        inJsonList(t.remoteFollows.remoteActorUri, actorUrisJson),
      ),
    ),
);

/**
 * The inboxes of the account's accepted remote followers, leaving out the
 * actors an admin suspended: their follows are severed in pages, and none
 * may get a post in the meantime.
 */
export const listAcceptedRemoteFollowerInboxes = statement<[targetAccountId: string]>(
  (targetAccountId) =>
    qb
      .select({
        inbox_uri: t.remoteActors.inboxUri,
        shared_inbox_uri: t.remoteActors.sharedInboxUri,
      })
      .from(t.remoteFollows)
      .innerJoin(t.remoteActors, eq(t.remoteActors.actorUri, t.remoteFollows.remoteActorUri))
      .where(
        and(
          eq(t.remoteFollows.targetAccountId, targetAccountId),
          eq(t.remoteFollows.followKind, literal("Accepted")),
          sql`${t.remoteFollows.remoteActorUri} NOT IN (SELECT actor_uri FROM remote_actor_moderation WHERE moderation = 'Suspended')`,
        ),
      ),
);

export const listAcceptedRemoteFollowerUris = statement<[targetAccountId: string, limit: number]>(
  (targetAccountId, limit) =>
    qb
      .select({ remote_actor_uri: t.remoteFollows.remoteActorUri })
      .from(t.remoteFollows)
      .where(
        and(
          eq(t.remoteFollows.targetAccountId, targetAccountId),
          eq(t.remoteFollows.followKind, literal("Accepted")),
        ),
      )
      .orderBy(desc(t.remoteFollows.createdAt))
      .limit(limit),
);

/**
 * The URIs of the account's accepted remote followers that are `prefix` or
 * under `prefix/`, compared case-sensitively (Mastodon's
 * `Account.matches_uri_prefix`). The range keeps the read on the account's
 * follower URIs; the last test leaves out other hosts that start alike.
 */
export const listRemoteFollowerUrisByPrefix = statement<[accountId: string, prefix: string]>(
  (accountId, prefix) =>
    qb
      .select({ remote_actor_uri: t.remoteFollows.remoteActorUri })
      .from(t.remoteFollows)
      .where(
        and(
          eq(t.remoteFollows.targetAccountId, accountId),
          gte(t.remoteFollows.remoteActorUri, prefix),
          sql`${t.remoteFollows.remoteActorUri} < ${prefix} || '0'`,
          or(
            eq(t.remoteFollows.remoteActorUri, prefix),
            sql`substr(${t.remoteFollows.remoteActorUri}, length(${prefix}) + 1, 1) = '/'`,
          ),
          eq(t.remoteFollows.followKind, literal("Accepted")),
        ),
      ),
);

export const rejectRemoteFollowRequest = statement<
  [targetAccountId: string, remoteActorUri: string]
>((targetAccountId, remoteActorUri) =>
  qb
    .delete(t.remoteFollows)
    .where(
      and(
        eq(t.remoteFollows.targetAccountId, targetAccountId),
        eq(t.remoteFollows.remoteActorUri, remoteActorUri),
        eq(t.remoteFollows.remoteRequestKind, literal("Queued")),
      ),
    )
    .returning({ remote_actor_uri: t.remoteFollows.remoteActorUri }),
);

/**
 * Record a remote actor's `Follow`, unless its `Undo` was handled first and
 * remembered after `undoneAfter` (`rememberUndoneFollow.sql`). Returns the
 * row only when the follow was recorded.
 */
export const upsertRemoteFollow = statement<
  [
    id: string,
    remoteActorUri: string,
    targetAccountId: string,
    remoteRequestKind: string,
    followKind: string,
    followActivityId: string | null,
    createdAt: string,
    undoneAfter: string,
  ]
>(
  (
    id,
    remoteActorUri,
    targetAccountId,
    remoteRequestKind,
    followKind,
    followActivityId,
    createdAt,
    undoneAfter,
  ) => sql`INSERT INTO ${t.remoteFollows} (
  id, remote_actor_uri, target_account_id, remote_request_kind, follow_kind, follow_activity_id, created_at
)
SELECT ${id}, ${remoteActorUri}, ${targetAccountId}, ${remoteRequestKind}, ${followKind}, ${followActivityId}, ${createdAt}
WHERE NOT EXISTS (
  SELECT 1 FROM ${t.undoneBeforeArrival}
  WHERE actor_uri = ${remoteActorUri} AND activity_uri = ${followActivityId} AND created_at > ${undoneAfter}
)
ON CONFLICT(remote_actor_uri, target_account_id) DO UPDATE SET
  remote_request_kind = excluded.remote_request_kind,
  follow_kind = excluded.follow_kind,
  follow_activity_id = excluded.follow_activity_id
RETURNING id`,
);
