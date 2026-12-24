import { and, asc, eq, gt, or, sql } from "drizzle-orm";
import { inJsonList, literal, qb, statement } from "../builder";
import * as t from "../schema";

export const acceptOutboundFollow = statement<
  [actorUri: string, followActivityId: string, accountId: string]
>((actorUri, followActivityId, accountId) =>
  qb
    .update(t.outboundFollows)
    .set({ state: "Accepted" })
    .where(
      and(
        eq(t.outboundFollows.actorUri, actorUri),
        or(
          eq(t.outboundFollows.followActivityId, followActivityId),
          eq(t.outboundFollows.accountId, accountId),
        ),
      ),
    )
    .returning({ id: t.outboundFollows.id }),
);

export const deleteOutboundFollow = statement<[accountId: string, actorUri: string]>(
  (accountId, actorUri) =>
    qb
      .delete(t.outboundFollows)
      .where(
        and(eq(t.outboundFollows.accountId, accountId), eq(t.outboundFollows.actorUri, actorUri)),
      )
      .returning({ follow_activity_id: t.outboundFollows.followActivityId }),
);

/**
 * Whether the account still follows the actor with notifications on, does
 * not mute it, and does not block or mute an account or actor the note `$4`
 * actively mentions, read when a queued `status` notification is sent, as
 * `FeedInsertWorker` runs `filter_from_home` when it runs.
 * A unary `+` on a target column keeps SQLite seeking a block or mute by
 * the follower, whose own are few, not by the target, which every account
 * that blocks or mutes it shares (D1 keeps no `sqlite_stat1`).
 */
export const findNotifyingRemoteFollow = statement<
  [accountId: string, actorUri: string, now: string, statusId: string]
>(
  (accountId, actorUri, now, statusId) => sql`SELECT 1 AS found FROM ${t.outboundFollows} f
WHERE f.account_id = ${accountId} AND f.actor_uri = ${actorUri} AND f.state = 'Accepted' AND f.notify != 0
  AND NOT EXISTS (
    SELECT 1 FROM ${t.mutes} m
    WHERE m.account_id = ${accountId} AND m.target_actor_uri = ${actorUri}
      AND (m.expires_at IS NULL OR m.expires_at > ${now})
  )
  AND NOT EXISTS (
    SELECT 1 FROM ${t.remoteStatusMentions} sm
    WHERE sm.status_id = ${statusId} AND sm.silent = 0
      AND (
        EXISTS (
          SELECT 1 FROM ${t.blocks} b
          WHERE b.blocker_account_id = ${accountId} AND +b.target_account_id = sm.account_id
        )
        OR EXISTS (
          SELECT 1 FROM ${t.mutes} m
          WHERE m.account_id = ${accountId} AND +m.target_account_id = sm.account_id
            AND (m.expires_at IS NULL OR m.expires_at > ${now})
        )
      )
  )
  AND NOT EXISTS (
    SELECT 1 FROM ${t.remoteStatusRemoteMentions} sm
    WHERE sm.status_id = ${statusId}
      AND (
        EXISTS (
          SELECT 1 FROM ${t.blocks} b
          WHERE b.blocker_account_id = ${accountId} AND b.target_actor_uri = sm.actor_uri
        )
        OR EXISTS (
          SELECT 1 FROM ${t.mutes} m
          WHERE m.account_id = ${accountId} AND m.target_actor_uri = sm.actor_uri
            AND (m.expires_at IS NULL OR m.expires_at > ${now})
        )
      )
  )`,
);

export const findOutboundFollow = statement<[accountId: string, actorUri: string]>(
  (accountId, actorUri) =>
    qb
      .select({
        id: t.outboundFollows.id,
        account_id: t.outboundFollows.accountId,
        actor_uri: t.outboundFollows.actorUri,
        follow_activity_id: t.outboundFollows.followActivityId,
        state: t.outboundFollows.state,
        reblogs: t.outboundFollows.reblogs,
        notify: t.outboundFollows.notify,
        languages_json: t.outboundFollows.languagesJson,
        created_at: t.outboundFollows.createdAt,
      })
      .from(t.outboundFollows)
      .where(
        and(eq(t.outboundFollows.accountId, accountId), eq(t.outboundFollows.actorUri, actorUri)),
      ),
);

export const findOutboundFollowsJson = statement<[accountId: string, actorUrisJson: string]>(
  (accountId, actorUrisJson) =>
    qb
      .select({
        id: t.outboundFollows.id,
        account_id: t.outboundFollows.accountId,
        actor_uri: t.outboundFollows.actorUri,
        follow_activity_id: t.outboundFollows.followActivityId,
        state: t.outboundFollows.state,
        reblogs: t.outboundFollows.reblogs,
        notify: t.outboundFollows.notify,
        languages_json: t.outboundFollows.languagesJson,
        created_at: t.outboundFollows.createdAt,
      })
      .from(t.outboundFollows)
      .where(
        and(
          eq(t.outboundFollows.accountId, accountId),
          inJsonList(t.outboundFollows.actorUri, actorUrisJson),
        ),
      ),
);

export const insertOutboundFollow = statement<
  [id: string, accountId: string, actorUri: string, followActivityId: string, createdAt: string]
>((id, accountId, actorUri, followActivityId, createdAt) =>
  qb
    .insert(t.outboundFollows)
    .values({
      id: id,
      accountId: accountId,
      actorUri: actorUri,
      followActivityId: followActivityId,
      state: "Requested",
      createdAt: createdAt,
    })
    .onConflictDoNothing({ target: [t.outboundFollows.accountId, t.outboundFollows.actorUri] })
    .returning({ id: t.outboundFollows.id }),
);

export const listAcceptedOutboundFollowActors = statement<
  [accountId: string, actorUrisJson: string]
>((accountId, actorUrisJson) =>
  qb
    .select({ actor_uri: t.outboundFollows.actorUri })
    .from(t.outboundFollows)
    .where(
      and(
        eq(t.outboundFollows.accountId, accountId),
        eq(t.outboundFollows.state, literal("Accepted")),
        inJsonList(t.outboundFollows.actorUri, actorUrisJson),
      ),
    ),
);

/**
 * Every local account's follow of the actor, accepted or requested, with the
 * account's username.
 */
export const listLocalFollowsOfActor = statement<[actorUri: string]>((actorUri) =>
  qb
    .select({
      account_id: t.outboundFollows.accountId,
      username: t.accounts.username,
      state: t.outboundFollows.state,
      follow_activity_id: t.outboundFollows.followActivityId,
    })
    .from(t.outboundFollows)
    .innerJoin(t.accounts, eq(t.accounts.id, t.outboundFollows.accountId))
    .where(eq(t.outboundFollows.actorUri, actorUri)),
);

/**
 * A follower who mutes the actor, notifications on or not, is left out:
 * Mastodon's `filter_from_home` filters a muted author's status. So is one
 * who blocks or mutes an account or actor the note `$3` actively mentions
 * (`crutches[:active_mentions]`): a silent mention is not an active one.
 * Only followers who signed in at or after `$4` count, as
 * `followers_for_local_distribution` keeps the users who signed in recently (`User.signed_in_recently`). A page lists the follows
 * after the follow id `$5` (empty for the first page), in id order.
 * A unary `+` on a target column keeps SQLite seeking a block or mute by
 * the follower, whose own are few, not by the target, which every account
 * that blocks or mutes it shares (D1 keeps no `sqlite_stat1`).
 */
export const listNotifyingRemoteFollowers = statement<
  [
    actorUri: string,
    now: string,
    statusId: string,
    activeSince: string,
    afterFollowId: string,
    limit: number,
  ]
>(
  (
    actorUri,
    now,
    statusId,
    activeSince,
    afterFollowId,
    limit,
  ) => sql`SELECT f.id, f.account_id, f.languages_json FROM ${t.outboundFollows} f
WHERE f.actor_uri = ${actorUri} AND f.id > ${afterFollowId} AND f.state = 'Accepted' AND f.notify != 0
  AND EXISTS (
    SELECT 1 FROM ${t.accounts} a
    WHERE a.id = f.account_id AND a.current_sign_in_at >= ${activeSince}
  )
  AND NOT EXISTS (
    SELECT 1 FROM ${t.mutes} m
    WHERE m.account_id = f.account_id AND m.target_actor_uri = ${actorUri}
      AND (m.expires_at IS NULL OR m.expires_at > ${now})
  )
  AND NOT EXISTS (
    SELECT 1 FROM ${t.remoteStatusMentions} sm
    WHERE sm.status_id = ${statusId} AND sm.silent = 0
      AND (
        EXISTS (
          SELECT 1 FROM ${t.blocks} b
          WHERE b.blocker_account_id = f.account_id AND +b.target_account_id = sm.account_id
        )
        OR EXISTS (
          SELECT 1 FROM ${t.mutes} m
          WHERE m.account_id = f.account_id AND +m.target_account_id = sm.account_id
            AND (m.expires_at IS NULL OR m.expires_at > ${now})
        )
      )
  )
  AND NOT EXISTS (
    SELECT 1 FROM ${t.remoteStatusRemoteMentions} sm
    WHERE sm.status_id = ${statusId}
      AND (
        EXISTS (
          SELECT 1 FROM ${t.blocks} b
          WHERE b.blocker_account_id = f.account_id AND b.target_actor_uri = sm.actor_uri
        )
        OR EXISTS (
          SELECT 1 FROM ${t.mutes} m
          WHERE m.account_id = f.account_id AND m.target_actor_uri = sm.actor_uri
            AND (m.expires_at IS NULL OR m.expires_at > ${now})
        )
      )
  )
ORDER BY f.id
LIMIT ${limit}`,
);

/**
 * The inboxes of the remote actors the account follows or asked to follow.
 */
export const listOutboundFollowInboxes = statement<[accountId: string]>((accountId) =>
  qb
    .select({ inbox_uri: t.remoteActors.inboxUri, shared_inbox_uri: t.remoteActors.sharedInboxUri })
    .from(t.outboundFollows)
    .innerJoin(t.remoteActors, eq(t.remoteActors.actorUri, t.outboundFollows.actorUri))
    .where(eq(t.outboundFollows.accountId, accountId)),
);

export const listOutboundFollowsByActor = statement<
  [actorUri: string, afterId: string, limit: number]
>((actorUri, afterId, limit) =>
  qb
    .select({
      id: t.outboundFollows.id,
      account_id: t.outboundFollows.accountId,
      actor_uri: t.outboundFollows.actorUri,
      follow_activity_id: t.outboundFollows.followActivityId,
      state: t.outboundFollows.state,
      reblogs: t.outboundFollows.reblogs,
      notify: t.outboundFollows.notify,
      languages_json: t.outboundFollows.languagesJson,
      created_at: t.outboundFollows.createdAt,
    })
    .from(t.outboundFollows)
    .where(and(eq(t.outboundFollows.actorUri, actorUri), gt(t.outboundFollows.id, afterId)))
    .orderBy(asc(t.outboundFollows.id))
    .limit(limit),
);

export const rejectOutboundFollow = statement<
  [actorUri: string, followActivityId: string, accountId: string]
>((actorUri, followActivityId, accountId) =>
  qb
    .delete(t.outboundFollows)
    .where(
      and(
        eq(t.outboundFollows.actorUri, actorUri),
        or(
          eq(t.outboundFollows.followActivityId, followActivityId),
          eq(t.outboundFollows.accountId, accountId),
        ),
      ),
    )
    .returning({ id: t.outboundFollows.id }),
);

/**
 * The actor takes back its `Accept` of the `Follow`: the follow is a request
 * again, as Mastodon's `Follow#revoke_request!`.
 */
export const revokeOutboundFollow = statement<[actorUri: string, followActivityId: string]>(
  (actorUri, followActivityId) =>
    qb
      .update(t.outboundFollows)
      .set({ state: "Requested" })
      .where(
        and(
          eq(t.outboundFollows.actorUri, actorUri),
          eq(t.outboundFollows.followActivityId, followActivityId),
          eq(t.outboundFollows.state, literal("Accepted")),
        ),
      ),
);

export const updateOutboundFollowOptions = statement<
  [
    accountId: string,
    actorUri: string,
    reblogs: number | null,
    notify: number | null,
    languagesJson: string | null,
  ]
>((accountId, actorUri, reblogs, notify, languagesJson) =>
  qb
    .update(t.outboundFollows)
    .set({
      reblogs: sql`COALESCE(${reblogs}, ${t.outboundFollows.reblogs})`,
      notify: sql`COALESCE(${notify}, ${t.outboundFollows.notify})`,
      languagesJson: sql`COALESCE(${languagesJson}, ${t.outboundFollows.languagesJson})`,
    })
    .where(
      and(eq(t.outboundFollows.accountId, accountId), eq(t.outboundFollows.actorUri, actorUri)),
    ),
);
