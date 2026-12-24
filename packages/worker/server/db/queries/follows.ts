import { and, asc, eq, gt, sql } from "drizzle-orm";
import { inJsonList, literal, qb, statement } from "../builder";
import * as t from "../schema";

export const authorizeFollowRequest = statement<
  [targetAccountId: string, followerAccountId: string, acceptedAt: string]
>((targetAccountId, followerAccountId, acceptedAt) =>
  qb
    .update(t.follows)
    .set({ kind: "Accepted", createdAt: sql`${acceptedAt}` })
    .where(
      and(
        eq(t.follows.targetAccountId, targetAccountId),
        eq(t.follows.followerAccountId, followerAccountId),
        eq(t.follows.kind, literal("Pending")),
      ),
    )
    .returning({ follower_account_id: t.follows.followerAccountId }),
);

export const deleteFollow = statement<[followerId: string, targetId: string]>(
  (followerId, targetId) =>
    qb
      .delete(t.follows)
      .where(
        and(eq(t.follows.followerAccountId, followerId), eq(t.follows.targetAccountId, targetId)),
      ),
);

export const findFollowKind = statement<[followerId: string, targetId: string]>(
  (followerId, targetId) =>
    qb
      .select({
        kind: t.follows.kind,
        reblogs: t.follows.reblogs,
        notify: t.follows.notify,
        languages_json: t.follows.languagesJson,
      })
      .from(t.follows)
      .where(
        and(eq(t.follows.followerAccountId, followerId), eq(t.follows.targetAccountId, targetId)),
      ),
);

export const findFollowKindsFromFollowersJson = statement<
  [followerIdsJson: string, targetId: string]
>((followerIdsJson, targetId) =>
  qb
    .select({ follower_account_id: t.follows.followerAccountId, kind: t.follows.kind })
    .from(t.follows)
    .where(
      and(
        inJsonList(t.follows.followerAccountId, followerIdsJson),
        eq(t.follows.targetAccountId, targetId),
      ),
    ),
);

export const findFollowKindsToTargetsJson = statement<[followerId: string, targetIdsJson: string]>(
  (followerId, targetIdsJson) =>
    qb
      .select({
        target_account_id: t.follows.targetAccountId,
        kind: t.follows.kind,
        reblogs: t.follows.reblogs,
        notify: t.follows.notify,
        languages_json: t.follows.languagesJson,
      })
      .from(t.follows)
      .where(
        and(
          eq(t.follows.followerAccountId, followerId),
          inJsonList(t.follows.targetAccountId, targetIdsJson),
        ),
      ),
);

export const insertFollowOrIgnore = statement<
  [id: string, followerId: string, targetId: string, kind: string, createdAt: string]
>(
  (
    id,
    followerId,
    targetId,
    kind,
    createdAt,
  ) => sql`INSERT OR IGNORE INTO ${t.follows} (id, follower_account_id, target_account_id, kind, created_at)
VALUES (${id}, ${followerId}, ${targetId}, ${kind}, ${createdAt})
RETURNING id`,
);

export const listAcceptedFollowerIds = statement<[targetAccountId: string]>((targetAccountId) =>
  qb
    .select({ follower_account_id: t.follows.followerAccountId })
    .from(t.follows)
    .where(
      and(eq(t.follows.targetAccountId, targetAccountId), eq(t.follows.kind, literal("Accepted"))),
    ),
);

export const listAcceptedFollowsPage = statement<
  [targetAccountId: string, afterId: string, limit: number]
>((targetAccountId, afterId, limit) =>
  qb
    .select({
      id: t.follows.id,
      follower_account_id: t.follows.followerAccountId,
      reblogs: t.follows.reblogs,
      notify: t.follows.notify,
      languages_json: t.follows.languagesJson,
    })
    .from(t.follows)
    .where(
      and(
        eq(t.follows.targetAccountId, targetAccountId),
        eq(t.follows.kind, literal("Accepted")),
        gt(t.follows.id, afterId),
      ),
    )
    .orderBy(asc(t.follows.id))
    .limit(limit),
);

/**
 * For each target, the first $3 accounts by username that the viewer follows
 * and that follow the target.
 */
export const listFamiliarFollowerIdsJson = statement<
  [viewerId: string, targetIdsJson: string, limit: number]
>(
  (viewerId, targetIdsJson, limit) => sql`SELECT target_id, id FROM (
  SELECT familiar_follows.target_account_id AS target_id, a.id AS id,
         ROW_NUMBER() OVER (
           PARTITION BY familiar_follows.target_account_id ORDER BY a.username ASC
         ) AS position
  FROM ${t.follows} viewer_follows
  JOIN ${t.follows} familiar_follows
    ON familiar_follows.follower_account_id = viewer_follows.target_account_id
  JOIN ${t.accounts} a
    ON a.id = familiar_follows.follower_account_id
  WHERE viewer_follows.follower_account_id = ${viewerId}
    AND viewer_follows.kind = 'Accepted'
    AND familiar_follows.target_account_id IN (SELECT value FROM json_each(${targetIdsJson}))
    AND familiar_follows.kind = 'Accepted'
)
WHERE position <= ${limit}
ORDER BY target_id, position`,
);

export const listFollowedAccountIds = statement<[followerId: string, targetIdsJson: string]>(
  (followerId, targetIdsJson) =>
    qb
      .select({ target_account_id: t.follows.targetAccountId })
      .from(t.follows)
      .where(
        and(
          eq(t.follows.followerAccountId, followerId),
          eq(t.follows.kind, literal("Accepted")),
          inJsonList(t.follows.targetAccountId, targetIdsJson),
        ),
      ),
);

export const listFollowingAccountIds = statement<[accountId: string]>((accountId) =>
  qb
    .select({ target_account_id: t.follows.targetAccountId })
    .from(t.follows)
    .where(
      and(eq(t.follows.followerAccountId, accountId), eq(t.follows.kind, literal("Accepted"))),
    ),
);

/**
 * Only followers with a `user` or `list` stream open: a hub drops an event
 * for a stream it does not hold, so the others need no render. The
 * followers of the entry's hashtags are asked too; whether the entry is on
 * their home is the home query's answer. Only accounts that signed in at or
 * after `$6` are told, as `FeedManager#push_to_home` and `#push_to_list`
 * push only to a user who signed in recently (`User.signed_in_recently`).
 */
export const listHomeFanOutAccounts = statement<
  [
    accountId: string,
    actorUri: string,
    afterAccountId: string,
    limit: number,
    entryId: string,
    activeSince: string,
  ]
>(
  (accountId, actorUri, afterAccountId, limit, entryId, activeSince) => sql`SELECT account_id FROM (
  SELECT follower_account_id AS account_id FROM ${t.follows}
  WHERE target_account_id = ${accountId} AND kind = 'Accepted' AND follower_account_id > ${afterAccountId}
  UNION
  SELECT account_id FROM ${t.outboundFollows}
  WHERE actor_uri = ${actorUri} AND state = 'Accepted' AND account_id > ${afterAccountId}
  UNION
  SELECT account_id FROM ${t.followedTags}
  WHERE account_id > ${afterAccountId} AND tag_name IN (
    SELECT tag FROM ${t.localStatusTags} WHERE status_id = ${entryId}
    UNION ALL
    SELECT tag FROM ${t.remoteStatusTags} WHERE status_id = ${entryId}
  )
)
WHERE EXISTS (
  SELECT 1 FROM ${t.streamSubscriptions} s
  WHERE s.hub = account_id AND s.stream IN ('user', 'list')
)
AND EXISTS (
  SELECT 1 FROM ${t.accounts} a WHERE a.id = account_id AND a.current_sign_in_at >= ${activeSince}
)
ORDER BY account_id LIMIT ${limit}`,
);

/**
 * A follower who mutes the account, notifications on or not, is left out:
 * Mastodon's `filter_from_home` filters a muted author's status. So is one
 * who blocks or mutes an account or actor the note `$3` mentions
 * (`crutches[:active_mentions]`). Only followers who signed in at or after
 * `$4` count, as `followers_for_local_distribution` keeps the users who
 * signed in recently (`User.signed_in_recently`). A page lists the follows
 * after the follow id `$5` (empty for the first page), in id order, as
 * Mastodon's `find_in_batches`.
 * A unary `+` on a target column keeps SQLite seeking a block or mute by
 * the follower, whose own are few, not by the target, which every account
 * that blocks or mutes it shares (D1 keeps no `sqlite_stat1`).
 */
export const listNotifyingFollowers = statement<
  [
    accountId: string,
    now: string,
    statusId: string,
    activeSince: string,
    afterFollowId: string,
    limit: number,
  ]
>(
  (
    accountId,
    now,
    statusId,
    activeSince,
    afterFollowId,
    limit,
  ) => sql`SELECT f.id, f.follower_account_id, f.languages_json FROM ${t.follows} f
WHERE f.target_account_id = ${accountId} AND f.id > ${afterFollowId} AND f.follower_account_id != ${accountId} AND f.kind = 'Accepted' AND f.notify != 0
  AND EXISTS (
    SELECT 1 FROM ${t.accounts} a
    WHERE a.id = f.follower_account_id AND a.current_sign_in_at >= ${activeSince}
  )
  AND NOT EXISTS (
    SELECT 1 FROM ${t.mutes} m
    WHERE m.account_id = f.follower_account_id AND +m.target_account_id = ${accountId}
      AND (m.expires_at IS NULL OR m.expires_at > ${now})
  )
  AND NOT EXISTS (
    SELECT 1 FROM ${t.statusMentions} sm
    WHERE sm.status_id = ${statusId} AND sm.silent = 0
      AND (
        EXISTS (
          SELECT 1 FROM ${t.blocks} b
          WHERE b.blocker_account_id = f.follower_account_id AND +b.target_account_id = sm.account_id
        )
        OR EXISTS (
          SELECT 1 FROM ${t.mutes} m
          WHERE m.account_id = f.follower_account_id AND +m.target_account_id = sm.account_id
            AND (m.expires_at IS NULL OR m.expires_at > ${now})
        )
      )
  )
  AND NOT EXISTS (
    SELECT 1 FROM ${t.statusRemoteMentions} sm
    WHERE sm.status_id = ${statusId} AND sm.silent = 0
      AND (
        EXISTS (
          SELECT 1 FROM ${t.blocks} b
          WHERE b.blocker_account_id = f.follower_account_id AND b.target_actor_uri = sm.actor_uri
        )
        OR EXISTS (
          SELECT 1 FROM ${t.mutes} m
          WHERE m.account_id = f.follower_account_id AND m.target_actor_uri = sm.actor_uri
            AND (m.expires_at IS NULL OR m.expires_at > ${now})
        )
      )
  )
ORDER BY f.id
LIMIT ${limit}`,
);

/**
 * `listNotifyingFollowers` for the followers among `$5` only: a direct
 * note's `status` notification reaches only the accounts it mentions
 * (`deliver_to_mentioned_followers!`), so their follows are sought by the
 * follower, not paged through every follower of the account. The same
 * activity, mute, block and mention rules apply; the unary `+` on target
 * columns is explained there. Here it also keeps the follows sought by
 * follower (`$5`), not by the account every one of them follows.
 */
export const listNotifyingFollowersAmong = statement<
  [accountId: string, now: string, statusId: string, activeSince: string, followerIdsJson: string]
>(
  (
    accountId,
    now,
    statusId,
    activeSince,
    followerIdsJson,
  ) => sql`SELECT f.follower_account_id, f.languages_json FROM ${t.follows} f
WHERE f.follower_account_id IN (SELECT value FROM json_each(${followerIdsJson}))
  AND +f.target_account_id = ${accountId} AND f.follower_account_id != ${accountId} AND f.kind = 'Accepted' AND f.notify != 0
  AND EXISTS (
    SELECT 1 FROM ${t.accounts} a
    WHERE a.id = f.follower_account_id AND a.current_sign_in_at >= ${activeSince}
  )
  AND NOT EXISTS (
    SELECT 1 FROM ${t.mutes} m
    WHERE m.account_id = f.follower_account_id AND +m.target_account_id = ${accountId}
      AND (m.expires_at IS NULL OR m.expires_at > ${now})
  )
  AND NOT EXISTS (
    SELECT 1 FROM ${t.statusMentions} sm
    WHERE sm.status_id = ${statusId} AND sm.silent = 0
      AND (
        EXISTS (
          SELECT 1 FROM ${t.blocks} b
          WHERE b.blocker_account_id = f.follower_account_id AND +b.target_account_id = sm.account_id
        )
        OR EXISTS (
          SELECT 1 FROM ${t.mutes} m
          WHERE m.account_id = f.follower_account_id AND +m.target_account_id = sm.account_id
            AND (m.expires_at IS NULL OR m.expires_at > ${now})
        )
      )
  )
  AND NOT EXISTS (
    SELECT 1 FROM ${t.statusRemoteMentions} sm
    WHERE sm.status_id = ${statusId} AND sm.silent = 0
      AND (
        EXISTS (
          SELECT 1 FROM ${t.blocks} b
          WHERE b.blocker_account_id = f.follower_account_id AND b.target_actor_uri = sm.actor_uri
        )
        OR EXISTS (
          SELECT 1 FROM ${t.mutes} m
          WHERE m.account_id = f.follower_account_id AND m.target_actor_uri = sm.actor_uri
            AND (m.expires_at IS NULL OR m.expires_at > ${now})
        )
      )
  )`,
);

export const listSuggestionExclusionIds = statement<[viewerId: string, now: string]>(
  (viewerId, now) => sql`SELECT target_account_id AS id FROM ${t.follows}
  WHERE follower_account_id = ${viewerId} AND target_account_id IS NOT NULL
UNION
SELECT target_account_id FROM ${t.blocks}
  WHERE blocker_account_id = ${viewerId} AND target_account_id IS NOT NULL
UNION
SELECT target_account_id FROM ${t.mutes}
  WHERE account_id = ${viewerId} AND target_account_id IS NOT NULL
    AND (expires_at IS NULL OR expires_at > ${now})
UNION
SELECT target_account_id FROM ${t.suggestionDismissals}
  WHERE account_id = ${viewerId}`,
);

/**
 * What grants the viewer a restricted status, in one statement however many there are:
 * `Follow` rows name the local authors of $2 and `OutboundFollow` rows the remote actors of $3
 * the viewer follows (accepted); `Status` rows name the local statuses of $4 that mention the
 * viewer; `RemoteStatus` rows name the remote statuses of $6 that address the viewer.
 * The direct notes of $5 and the direct notes they reply through come back once each, however
 * many of $5 share them: `DirectGrant` names one the viewer wrote or is mentioned on, and
 * `DirectReply` one it is not, with `parent_id` the direct note it replies to, if any. The
 * caller walks each note of $5 up those rows, so the chain is read once, not once per note.
 * CROSS JOIN keeps the walk driven from the chain's ids by primary key; the visibility and
 * reply indexes otherwise tempt the planner into scanning every status.
 */
export const listViewerStatusAccessJson = statement<
  [
    viewerId: string,
    followedAuthorIdsJson: string,
    followedActorUrisJson: string,
    mentionedStatusIdsJson: string,
    directStatusIdsJson: string,
    mentionedRemoteStatusIdsJson: string,
  ]
>(
  (
    viewerId,
    followedAuthorIdsJson,
    followedActorUrisJson,
    mentionedStatusIdsJson,
    directStatusIdsJson,
    mentionedRemoteStatusIdsJson,
  ) => sql`WITH RECURSIVE direct_chain(id) AS (
  SELECT value FROM json_each(${directStatusIdsJson})
  UNION
  SELECT parent.id
  FROM direct_chain
  CROSS JOIN ${t.statuses} AS child ON child.id = direct_chain.id
  CROSS JOIN ${t.statuses} AS parent ON parent.id = child.in_reply_to_id
  WHERE parent.kind = 'LocalNote' AND parent.visibility = 'direct'
)
SELECT 'Follow' AS grant_kind, target_account_id AS grant_key, NULL AS parent_id FROM ${t.follows}
WHERE follower_account_id = ${viewerId} AND kind = 'Accepted'
  AND target_account_id IN (SELECT value FROM json_each(${followedAuthorIdsJson}))
UNION ALL
SELECT 'OutboundFollow' AS grant_kind, actor_uri AS grant_key, NULL AS parent_id
FROM ${t.outboundFollows}
WHERE account_id = ${viewerId} AND state = 'Accepted'
  AND actor_uri IN (SELECT value FROM json_each(${followedActorUrisJson}))
UNION ALL
SELECT 'Status' AS grant_kind, status_id AS grant_key, NULL AS parent_id FROM ${t.statusMentions}
WHERE account_id = ${viewerId} AND status_id IN (SELECT value FROM json_each(${mentionedStatusIdsJson}))
UNION ALL
SELECT
  CASE
    WHEN node.account_id = ${viewerId}
      OR EXISTS (SELECT 1 FROM ${t.statusMentions} WHERE status_id = node.id AND account_id = ${viewerId})
    THEN 'DirectGrant'
    ELSE 'DirectReply'
  END AS grant_kind,
  node.id AS grant_key,
  parent.id AS parent_id
FROM direct_chain
CROSS JOIN ${t.statuses} AS node ON node.id = direct_chain.id
LEFT JOIN ${t.statuses} AS parent ON parent.id = node.in_reply_to_id
  AND parent.kind = 'LocalNote' AND parent.visibility = 'direct'
UNION ALL
SELECT 'RemoteStatus' AS grant_kind, status_id AS grant_key, NULL AS parent_id
FROM ${t.remoteStatusMentions}
WHERE account_id = ${viewerId} AND status_id IN (SELECT value FROM json_each(${mentionedRemoteStatusIdsJson}))`,
);

export const rejectFollowRequest = statement<[targetAccountId: string, followerAccountId: string]>(
  (targetAccountId, followerAccountId) =>
    qb
      .delete(t.follows)
      .where(
        and(
          eq(t.follows.targetAccountId, targetAccountId),
          eq(t.follows.followerAccountId, followerAccountId),
          eq(t.follows.kind, literal("Pending")),
        ),
      )
      .returning({ follower_account_id: t.follows.followerAccountId }),
);

export const upsertFollowOptions = statement<
  [followerId: string, targetId: string, reblogs: number, notify: number, languagesJson: string]
>((followerId, targetId, reblogs, notify, languagesJson) =>
  qb
    .update(t.follows)
    .set({ reblogs: sql`${reblogs}`, notify: sql`${notify}`, languagesJson: sql`${languagesJson}` })
    .where(
      and(eq(t.follows.followerAccountId, followerId), eq(t.follows.targetAccountId, targetId)),
    ),
);
