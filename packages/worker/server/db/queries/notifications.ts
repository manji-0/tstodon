import { and, desc, eq, sql } from "drizzle-orm";
import { inJsonList, qb, statement } from "../builder";
import * as t from "../schema";

/**
 * At most `limit` notifications, as Mastodon counts `paginate_by_min_id(limit, ...)`.
 */
export const countUnreadNotifications = statement<
  [accountId: string, markerId: string, now: string, limit: number]
>(
  (
    accountId,
    markerId,
    now,
    limit,
  ) => sql`SELECT COUNT(*) AS count FROM (SELECT 1 FROM ${t.notifications} n
WHERE n.account_id = ${accountId}
  AND n.id > ${markerId}
  AND n.created_at > COALESCE(
    (SELECT cleared_at FROM ${t.notificationClearMarkers} WHERE account_id = ${accountId}), ''
  )
  AND n.id NOT IN (
    SELECT notification_id FROM ${t.notificationDismissals} WHERE account_id = ${accountId}
  )
  AND n.id NOT IN (
    SELECT notification_id FROM ${t.notificationRequests} WHERE account_id = ${accountId}
  )
  AND n.from_account_id NOT IN (
    SELECT target_account_id FROM ${t.blocks}
      WHERE blocker_account_id = ${accountId} AND target_account_id IS NOT NULL
    UNION ALL
    SELECT blocker_account_id FROM ${t.blocks}
      WHERE target_account_id = ${accountId} AND blocker_account_id IS NOT NULL
    UNION ALL
    SELECT target_account_id FROM ${t.mutes}
      WHERE account_id = ${accountId} AND target_account_id IS NOT NULL AND notifications != 0
        AND (expires_at IS NULL OR expires_at > ${now})
  )
  -- Remote senders are blocked and muted by actor URI.
  AND COALESCE(n.from_actor_uri, '') NOT IN (
    SELECT target_actor_uri FROM ${t.blocks} WHERE blocker_account_id = ${accountId}
    UNION ALL
    SELECT target_actor_uri FROM ${t.mutes}
      WHERE account_id = ${accountId} AND notifications != 0
        AND (expires_at IS NULL OR expires_at > ${now})
  )
  LIMIT ${limit}
)`,
);

export const deleteRemoteNotifications = statement<
  [fromActorUri: string, kindsJson: string, statusId: string]
>((fromActorUri, kindsJson, statusId) =>
  qb
    .delete(t.notifications)
    .where(
      and(
        eq(t.notifications.fromActorUri, fromActorUri),
        inJsonList(t.notifications.kind, kindsJson),
        eq(t.notifications.statusId, statusId),
      ),
    )
    .returning({ id: t.notifications.id }),
);

export const findNotificationById = statement<[id: string, accountId: string]>((id, accountId) =>
  qb
    .select({
      id: t.notifications.id,
      account_id: t.notifications.accountId,
      from_account_id: t.notifications.fromAccountId,
      kind: t.notifications.kind,
      status_id: t.notifications.statusId,
      target_account_id: t.notifications.targetAccountId,
      report_id: t.notifications.reportId,
      severance_event_id: t.notifications.severanceEventId,
      collection_id:
        sql`COALESCE(${t.notifications.collectionId}, ${t.notifications.remoteCollectionId})`.as(
          "collection_id",
        ),
      collection_item_id: t.notifications.collectionItemId,
      created_at: t.notifications.createdAt,
      group_key: t.notifications.groupKey,
      held: sql`${t.notifications.id} IN (SELECT notification_id FROM notification_requests WHERE account_id = ${accountId})`.as(
        "held",
      ),
    })
    .from(t.notifications)
    .where(and(eq(t.notifications.id, id), eq(t.notifications.accountId, accountId)))
    .limit(1),
);

/**
 * The hour bucket of the account's latest group of a type prefix, and when
 * its newest notification was recorded: what Mastodon's
 * `notif-group/{account}/{prefix}` Redis key holds. Buckets of one prefix only
 * grow, so the latest is the greatest key; bucket numbers keep six digits
 * until 2084, so string order is number order. Two index seeks.
 */
export const findNotificationGroupBucket = statement<[accountId: string, typePrefix: string]>(
  (accountId, typePrefix) =>
    qb
      .select({
        bucket:
          sql`CAST(substr(${t.notifications.groupKey}, length(${typePrefix}) + 2) AS INTEGER)`.as(
            "bucket",
          ),
        created_at: t.notifications.createdAt,
      })
      .from(t.notifications)
      .where(
        and(
          eq(t.notifications.accountId, accountId),
          sql`${t.notifications.groupKey} = (
    SELECT MAX(g.group_key) FROM notifications g
    WHERE g.account_id = ${accountId} AND g.group_key > ${typePrefix} || '-' AND g.group_key < ${typePrefix} || '.'
  )`,
        ),
      )
      .orderBy(desc(t.notifications.id))
      .limit(1),
);

export const findNotificationOwned = statement<[accountId: string, notificationId: string]>(
  (accountId, notificationId) =>
    qb
      .select({ present: sql`1`.as("present") })
      .from(t.notifications)
      .where(and(eq(t.notifications.id, notificationId), eq(t.notifications.accountId, accountId)))
      .limit(1),
);

export const insertNotification = statement<
  [
    id: string,
    accountId: string,
    fromAccountId: string,
    fromActorUri: string | null,
    kind: string,
    statusId: string | null,
    createdAt: string,
    targetAccountId: string | null,
    reportId: string | null,
    severanceEventId: string | null,
    groupKey: string | null,
    collectionId: string | null,
    collectionItemId: string | null,
    remoteCollectionId: string | null,
  ]
>(
  (
    id,
    accountId,
    fromAccountId,
    fromActorUri,
    kind,
    statusId,
    createdAt,
    targetAccountId,
    reportId,
    severanceEventId,
    groupKey,
    collectionId,
    collectionItemId,
    remoteCollectionId,
  ) =>
    qb.insert(t.notifications).values({
      id: id,
      accountId: accountId,
      fromAccountId: fromAccountId,
      fromActorUri: fromActorUri,
      kind: kind,
      statusId: statusId,
      createdAt: createdAt,
      targetAccountId: targetAccountId,
      reportId: reportId,
      severanceEventId: severanceEventId,
      groupKey: groupKey,
      collectionId: collectionId,
      collectionItemId: collectionItemId,
      remoteCollectionId: remoteCollectionId,
    }),
);

export const listNotifications = statement<
  [
    accountId: string,
    now: string,
    limit: number,
    typesJson: string,
    excludeTypesJson: string,
    fromAccountId: string,
    sinceId: string,
    maxId: string,
    includeFiltered: number,
    groupKey: string,
  ]
>(
  (
    accountId,
    now,
    limit,
    typesJson,
    excludeTypesJson,
    fromAccountId,
    sinceId,
    maxId,
    includeFiltered,
    groupKey,
  ) => sql`SELECT n.id, n.account_id, n.from_account_id, n.kind, n.status_id, n.target_account_id, n.report_id, n.severance_event_id, COALESCE(n.collection_id, n.remote_collection_id) AS collection_id, n.collection_item_id, n.created_at, n.group_key,
  n.id IN (SELECT notification_id FROM ${t.notificationRequests} WHERE account_id = ${accountId}) AS held
FROM ${t.notifications} n
WHERE n.account_id = ${accountId}
  -- Unary + keeps the planner off the created_at index, so it walks
  -- (account_id, id) in the page order instead of sorting every notification.
  AND +n.created_at > COALESCE(
    (SELECT cleared_at FROM ${t.notificationClearMarkers} WHERE account_id = ${accountId}), ''
  )
  AND n.id NOT IN (
    SELECT notification_id FROM ${t.notificationDismissals} WHERE account_id = ${accountId}
  )
  AND (
    ${includeFiltered} = 1
    OR n.id NOT IN (SELECT notification_id FROM ${t.notificationRequests} WHERE account_id = ${accountId})
  )
  AND (${typesJson} = '[]' OR n.kind IN (SELECT value FROM json_each(${typesJson})))
  AND (${excludeTypesJson} = '[]' OR n.kind NOT IN (SELECT value FROM json_each(${excludeTypesJson})))
  AND (${fromAccountId} = '' OR n.from_account_id = ${fromAccountId})
  -- The notifications that stored a group key.
  AND (${groupKey} = '' OR n.group_key = ${groupKey})
  AND n.id > ${sinceId}
  -- X'FF' is a BLOB, which sorts after every TEXT id: no max_id, no upper bound.
  AND n.id < COALESCE(NULLIF(${maxId}, ''), X'FF')
  AND n.from_account_id NOT IN (
    SELECT target_account_id FROM ${t.blocks}
      WHERE blocker_account_id = ${accountId} AND target_account_id IS NOT NULL
    UNION ALL
    SELECT blocker_account_id FROM ${t.blocks}
      WHERE target_account_id = ${accountId} AND blocker_account_id IS NOT NULL
    UNION ALL
    SELECT target_account_id FROM ${t.mutes}
      WHERE account_id = ${accountId} AND target_account_id IS NOT NULL AND notifications != 0
        AND (expires_at IS NULL OR expires_at > ${now})
  )
  -- Remote senders are blocked and muted by actor URI.
  AND COALESCE(n.from_actor_uri, '') NOT IN (
    SELECT target_actor_uri FROM ${t.blocks} WHERE blocker_account_id = ${accountId}
    UNION ALL
    SELECT target_actor_uri FROM ${t.mutes}
      WHERE account_id = ${accountId} AND notifications != 0
        AND (expires_at IS NULL OR expires_at > ${now})
  )
ORDER BY n.id DESC
LIMIT ${limit}`,
);

export const listNotificationsAscending = statement<
  [
    accountId: string,
    now: string,
    limit: number,
    typesJson: string,
    excludeTypesJson: string,
    fromAccountId: string,
    minId: string,
    includeFiltered: number,
    groupKey: string,
    maxId: string,
  ]
>(
  (
    accountId,
    now,
    limit,
    typesJson,
    excludeTypesJson,
    fromAccountId,
    minId,
    includeFiltered,
    groupKey,
    maxId,
  ) => sql`SELECT n.id, n.account_id, n.from_account_id, n.kind, n.status_id, n.target_account_id, n.report_id, n.severance_event_id, COALESCE(n.collection_id, n.remote_collection_id) AS collection_id, n.collection_item_id, n.created_at, n.group_key,
  n.id IN (SELECT notification_id FROM ${t.notificationRequests} WHERE account_id = ${accountId}) AS held
FROM ${t.notifications} n
WHERE n.account_id = ${accountId}
  -- Unary + keeps the planner off the created_at index, so it walks
  -- (account_id, id) in the page order instead of sorting every notification.
  AND +n.created_at > COALESCE(
    (SELECT cleared_at FROM ${t.notificationClearMarkers} WHERE account_id = ${accountId}), ''
  )
  AND n.id NOT IN (
    SELECT notification_id FROM ${t.notificationDismissals} WHERE account_id = ${accountId}
  )
  AND (
    ${includeFiltered} = 1
    OR n.id NOT IN (SELECT notification_id FROM ${t.notificationRequests} WHERE account_id = ${accountId})
  )
  AND (${typesJson} = '[]' OR n.kind IN (SELECT value FROM json_each(${typesJson})))
  AND (${excludeTypesJson} = '[]' OR n.kind NOT IN (SELECT value FROM json_each(${excludeTypesJson})))
  AND (${fromAccountId} = '' OR n.from_account_id = ${fromAccountId})
  -- The notifications that stored a group key.
  AND (${groupKey} = '' OR n.group_key = ${groupKey})
  AND n.id > ${minId}
  AND n.id < COALESCE(NULLIF(${maxId}, ''), X'FF')
  AND n.from_account_id NOT IN (
    SELECT target_account_id FROM ${t.blocks}
      WHERE blocker_account_id = ${accountId} AND target_account_id IS NOT NULL
    UNION ALL
    SELECT blocker_account_id FROM ${t.blocks}
      WHERE target_account_id = ${accountId} AND blocker_account_id IS NOT NULL
    UNION ALL
    SELECT target_account_id FROM ${t.mutes}
      WHERE account_id = ${accountId} AND target_account_id IS NOT NULL AND notifications != 0
        AND (expires_at IS NULL OR expires_at > ${now})
  )
  -- Remote senders are blocked and muted by actor URI.
  AND COALESCE(n.from_actor_uri, '') NOT IN (
    SELECT target_actor_uri FROM ${t.blocks} WHERE blocker_account_id = ${accountId}
    UNION ALL
    SELECT target_actor_uri FROM ${t.mutes}
      WHERE account_id = ${accountId} AND notifications != 0
        AND (expires_at IS NULL OR expires_at > ${now})
  )
ORDER BY n.id ASC
LIMIT ${limit}`,
);

/**
 * The representative of each of the first `limit` groups above `min_id` (and
 * below `max_id`), oldest first: the oldest visible notification of each
 * group not met yet, as Mastodon's `paginate_groups` reading `:asc`.
 * Each step seeks the next notification whose key is not among the keys met,
 * so a long run of one group costs one statement, not one request per row.
 * The key is `NotificationGroup.key`'s: the stored one for a grouped type.
 */
export const pageNotificationGroupsNewer = statement<
  [
    accountId: string,
    now: string,
    limit: number,
    typesJson: string,
    excludeTypesJson: string,
    fromAccountId: string,
    includeFiltered: number,
    groupedTypesJson: string,
    allowHostsJson: string,
    maxId: string,
    minId: string,
  ]
>(
  (
    accountId,
    now,
    limit,
    typesJson,
    excludeTypesJson,
    fromAccountId,
    includeFiltered,
    groupedTypesJson,
    allowHostsJson,
    maxId,
    minId,
  ) => sql`WITH RECURSIVE
candidates(id, group_key) AS NOT MATERIALIZED (
  SELECT n.id,
    CASE
      WHEN n.group_key IS NOT NULL AND n.kind IN (SELECT value FROM json_each(${groupedTypesJson})) THEN n.group_key
      ELSE 'ungrouped-' || n.id
    END
  FROM ${t.notifications} n
  WHERE n.account_id = ${accountId}
    AND +n.created_at > COALESCE(
      (SELECT cleared_at FROM ${t.notificationClearMarkers} WHERE account_id = ${accountId}), ''
    )
    AND n.id NOT IN (SELECT notification_id FROM ${t.notificationDismissals} WHERE account_id = ${accountId})
    AND n.from_account_id NOT IN (
      SELECT target_account_id FROM ${t.blocks}
        WHERE blocker_account_id = ${accountId} AND target_account_id IS NOT NULL
      UNION
      SELECT blocker_account_id FROM ${t.blocks}
        WHERE target_account_id = ${accountId} AND blocker_account_id IS NOT NULL
      UNION
      SELECT target_account_id FROM ${t.mutes}
        WHERE account_id = ${accountId} AND target_account_id IS NOT NULL AND notifications != 0
          AND (expires_at IS NULL OR expires_at > ${now})
    )
    AND COALESCE(n.from_actor_uri, '') NOT IN (
      SELECT target_actor_uri FROM ${t.blocks} WHERE blocker_account_id = ${accountId}
      UNION
      SELECT target_actor_uri FROM ${t.mutes}
        WHERE account_id = ${accountId} AND notifications != 0
          AND (expires_at IS NULL OR expires_at > ${now})
    )
    -- The sender is available, as \`availableAccountIds\` decides it.
    AND (
      EXISTS (
        SELECT 1 FROM ${t.accounts} a
        WHERE a.id = n.from_account_id
          AND a.id NOT IN (SELECT account_id FROM ${t.accountModeration} WHERE moderation = 'Suspended')
      )
      OR EXISTS (
        SELECT 1 FROM ${t.remoteActors} ra
        WHERE ra.actor_uri = n.from_actor_uri
          AND ra.actor_uri NOT IN (
            SELECT actor_uri FROM ${t.remoteActorModeration} WHERE moderation = 'Suspended'
          )
          AND NOT EXISTS (
            SELECT 1 FROM ${t.remoteActorRules} x
            WHERE x.actor_uri = ra.actor_uri AND x.severity = 'suspend'
          )
          AND (json_array_length(${allowHostsJson}) = 0 OR ra.uri_host IN (SELECT value FROM json_each(${allowHostsJson})))
          AND (json_array_length(${allowHostsJson}) = 0 OR EXISTS (
            SELECT 1 FROM json_each(${allowHostsJson}) AS allowed
            WHERE allowed.value = lower(ra.domain)
              OR (substr(lower(ra.domain), 1, length(allowed.value) + 1) = allowed.value || ':'
                AND length(ra.domain) > length(allowed.value) + 1
                AND substr(ra.domain, length(allowed.value) + 2) NOT GLOB '*[^0-9]*')
          ))
      )
    )
    AND (${includeFiltered} = 1 OR NOT n.id IN (SELECT notification_id FROM ${t.notificationRequests} WHERE account_id = ${accountId}))
    AND (${typesJson} = '[]' OR n.kind IN (SELECT value FROM json_each(${typesJson})))
    AND (${excludeTypesJson} = '[]' OR n.kind NOT IN (SELECT value FROM json_each(${excludeTypesJson})))
    AND (${fromAccountId} = '' OR n.from_account_id = ${fromAccountId})
    AND n.id < COALESCE(NULLIF(${maxId}, ''), '~')
    AND n.id > ${minId}
),
-- \`entry\` is a notification's \`id group_key\` (an id holds no space); \`met\`
-- the keys of the entries before it.
walk(entry, met, depth) AS (
  SELECT (SELECT id || ' ' || group_key FROM candidates ORDER BY id ASC LIMIT 1), json_array(), 1
  WHERE ${limit} > 0
  UNION ALL
  SELECT (
      SELECT next.id || ' ' || next.group_key FROM candidates next
      WHERE next.id > substr(w.entry, 1, instr(w.entry, ' ') - 1)
        AND next.group_key <> substr(w.entry, instr(w.entry, ' ') + 1)
        AND next.group_key NOT IN (SELECT value FROM json_each(w.met))
      ORDER BY next.id ASC
      LIMIT 1
    ),
    json_insert(w.met, '$[#]', substr(w.entry, instr(w.entry, ' ') + 1)),
    w.depth + 1
  FROM walk w
  WHERE w.entry IS NOT NULL AND w.depth < ${limit}
)
SELECT substr(entry, 1, instr(entry, ' ') - 1) AS id, substr(entry, instr(entry, ' ') + 1) AS group_key
FROM walk
WHERE entry IS NOT NULL
ORDER BY id DESC`,
);

/**
 * The representative of each of the first `limit` groups below `max_id` (and
 * above `since_id`), newest first: the newest visible notification of each
 * group not met yet, as Mastodon's `paginate_groups` reading `:desc`.
 * Each step seeks the next notification whose key is not among the keys met,
 * so a long run of one group costs one statement, not one request per row.
 * The key is `NotificationGroup.key`'s: the stored one for a grouped type.
 */
export const pageNotificationGroupsOlder = statement<
  [
    accountId: string,
    now: string,
    limit: number,
    typesJson: string,
    excludeTypesJson: string,
    fromAccountId: string,
    includeFiltered: number,
    groupedTypesJson: string,
    allowHostsJson: string,
    maxId: string,
    sinceId: string,
  ]
>(
  (
    accountId,
    now,
    limit,
    typesJson,
    excludeTypesJson,
    fromAccountId,
    includeFiltered,
    groupedTypesJson,
    allowHostsJson,
    maxId,
    sinceId,
  ) => sql`WITH RECURSIVE
candidates(id, group_key) AS NOT MATERIALIZED (
  SELECT n.id,
    CASE
      WHEN n.group_key IS NOT NULL AND n.kind IN (SELECT value FROM json_each(${groupedTypesJson})) THEN n.group_key
      ELSE 'ungrouped-' || n.id
    END
  FROM ${t.notifications} n
  WHERE n.account_id = ${accountId}
    AND +n.created_at > COALESCE(
      (SELECT cleared_at FROM ${t.notificationClearMarkers} WHERE account_id = ${accountId}), ''
    )
    AND n.id NOT IN (SELECT notification_id FROM ${t.notificationDismissals} WHERE account_id = ${accountId})
    AND n.from_account_id NOT IN (
      SELECT target_account_id FROM ${t.blocks}
        WHERE blocker_account_id = ${accountId} AND target_account_id IS NOT NULL
      UNION
      SELECT blocker_account_id FROM ${t.blocks}
        WHERE target_account_id = ${accountId} AND blocker_account_id IS NOT NULL
      UNION
      SELECT target_account_id FROM ${t.mutes}
        WHERE account_id = ${accountId} AND target_account_id IS NOT NULL AND notifications != 0
          AND (expires_at IS NULL OR expires_at > ${now})
    )
    AND COALESCE(n.from_actor_uri, '') NOT IN (
      SELECT target_actor_uri FROM ${t.blocks} WHERE blocker_account_id = ${accountId}
      UNION
      SELECT target_actor_uri FROM ${t.mutes}
        WHERE account_id = ${accountId} AND notifications != 0
          AND (expires_at IS NULL OR expires_at > ${now})
    )
    -- The sender is available, as \`availableAccountIds\` decides it.
    AND (
      EXISTS (
        SELECT 1 FROM ${t.accounts} a
        WHERE a.id = n.from_account_id
          AND a.id NOT IN (SELECT account_id FROM ${t.accountModeration} WHERE moderation = 'Suspended')
      )
      OR EXISTS (
        SELECT 1 FROM ${t.remoteActors} ra
        WHERE ra.actor_uri = n.from_actor_uri
          AND ra.actor_uri NOT IN (
            SELECT actor_uri FROM ${t.remoteActorModeration} WHERE moderation = 'Suspended'
          )
          AND NOT EXISTS (
            SELECT 1 FROM ${t.remoteActorRules} x
            WHERE x.actor_uri = ra.actor_uri AND x.severity = 'suspend'
          )
          AND (json_array_length(${allowHostsJson}) = 0 OR ra.uri_host IN (SELECT value FROM json_each(${allowHostsJson})))
          AND (json_array_length(${allowHostsJson}) = 0 OR EXISTS (
            SELECT 1 FROM json_each(${allowHostsJson}) AS allowed
            WHERE allowed.value = lower(ra.domain)
              OR (substr(lower(ra.domain), 1, length(allowed.value) + 1) = allowed.value || ':'
                AND length(ra.domain) > length(allowed.value) + 1
                AND substr(ra.domain, length(allowed.value) + 2) NOT GLOB '*[^0-9]*')
          ))
      )
    )
    AND (${includeFiltered} = 1 OR NOT n.id IN (SELECT notification_id FROM ${t.notificationRequests} WHERE account_id = ${accountId}))
    AND (${typesJson} = '[]' OR n.kind IN (SELECT value FROM json_each(${typesJson})))
    AND (${excludeTypesJson} = '[]' OR n.kind NOT IN (SELECT value FROM json_each(${excludeTypesJson})))
    AND (${fromAccountId} = '' OR n.from_account_id = ${fromAccountId})
    AND n.id < COALESCE(NULLIF(${maxId}, ''), '~')
    AND n.id > ${sinceId}
),
-- \`entry\` is a notification's \`id group_key\` (an id holds no space); \`met\`
-- the keys of the entries before it.
walk(entry, met, depth) AS (
  SELECT (SELECT id || ' ' || group_key FROM candidates ORDER BY id DESC LIMIT 1), json_array(), 1
  WHERE ${limit} > 0
  UNION ALL
  SELECT (
      SELECT next.id || ' ' || next.group_key FROM candidates next
      WHERE next.id < substr(w.entry, 1, instr(w.entry, ' ') - 1)
        AND next.group_key <> substr(w.entry, instr(w.entry, ' ') + 1)
        AND next.group_key NOT IN (SELECT value FROM json_each(w.met))
      ORDER BY next.id DESC
      LIMIT 1
    ),
    json_insert(w.met, '$[#]', substr(w.entry, instr(w.entry, ' ') + 1)),
    w.depth + 1
  FROM walk w
  WHERE w.entry IS NOT NULL AND w.depth < ${limit}
)
SELECT substr(entry, 1, instr(entry, ' ') - 1) AS id, substr(entry, instr(entry, ' ') + 1) AS group_key
FROM walk
WHERE entry IS NOT NULL
ORDER BY id DESC`,
);

export const purgeRemoteActorNotifications = statement<[actorUri: string]>((actorUri) =>
  qb.delete(t.notifications).where(eq(t.notifications.fromActorUri, actorUri)),
);

/**
 * Each group of `groupsJson` (`[{"key", "id"}]` for an ungrouped key,
 * `[{"key"}]` for a stored one) as Mastodon's `load_groups_data`: its newest
 * visible notification, count and three newest distinct senders up to the
 * range's upper end, and its oldest notification from the range's lower end.
 * An empty `upperId` or `lowerId` leaves that end open. Members are found by
 * id or by stored key through indexes and read once. A group with no visible
 * member has no row.
 */
export const summarizeNotificationGroups = statement<
  [
    accountId: string,
    now: string,
    groupsJson: string,
    allowHostsJson: string,
    upperId: string,
    upperInclusive: number,
    lowerId: string,
    lowerInclusive: number,
  ]
>(
  (
    accountId,
    now,
    groupsJson,
    allowHostsJson,
    upperId,
    upperInclusive,
    lowerId,
    lowerInclusive,
  ) => sql`WITH
groups AS (
  SELECT json_extract(value, '$.key') AS group_key,
    json_extract(value, '$.id') AS notification_id
  FROM json_each(${groupsJson})
),
candidates AS MATERIALIZED (
  SELECT g.group_key, n.id FROM groups g
    CROSS JOIN ${t.notifications} n ON n.id = g.notification_id AND n.account_id = ${accountId}
  UNION ALL
  SELECT g.group_key, n.id FROM groups g
    CROSS JOIN ${t.notifications} n ON n.account_id = ${accountId} AND n.group_key = g.group_key
    WHERE g.notification_id IS NULL
),
members AS MATERIALIZED (
  SELECT c.group_key, n.id, n.from_account_id
  FROM candidates c CROSS JOIN ${t.notifications} n ON n.id = c.id
  WHERE n.account_id = ${accountId}
    AND +n.created_at > COALESCE(
      (SELECT cleared_at FROM ${t.notificationClearMarkers} WHERE account_id = ${accountId}), ''
    )
    AND n.id NOT IN (SELECT notification_id FROM ${t.notificationDismissals} WHERE account_id = ${accountId})
    AND n.from_account_id NOT IN (
      SELECT target_account_id FROM ${t.blocks}
        WHERE blocker_account_id = ${accountId} AND target_account_id IS NOT NULL
      UNION
      SELECT blocker_account_id FROM ${t.blocks}
        WHERE target_account_id = ${accountId} AND blocker_account_id IS NOT NULL
      UNION
      SELECT target_account_id FROM ${t.mutes}
        WHERE account_id = ${accountId} AND target_account_id IS NOT NULL AND notifications != 0
          AND (expires_at IS NULL OR expires_at > ${now})
    )
    AND COALESCE(n.from_actor_uri, '') NOT IN (
      SELECT target_actor_uri FROM ${t.blocks} WHERE blocker_account_id = ${accountId}
      UNION
      SELECT target_actor_uri FROM ${t.mutes}
        WHERE account_id = ${accountId} AND notifications != 0
          AND (expires_at IS NULL OR expires_at > ${now})
    )
    -- The sender is available, as \`availableAccountIds\` decides it.
    AND (
      EXISTS (
        SELECT 1 FROM ${t.accounts} a
        WHERE a.id = n.from_account_id
          AND a.id NOT IN (SELECT account_id FROM ${t.accountModeration} WHERE moderation = 'Suspended')
      )
      OR EXISTS (
        SELECT 1 FROM ${t.remoteActors} ra
        WHERE ra.actor_uri = n.from_actor_uri
          AND ra.actor_uri NOT IN (
            SELECT actor_uri FROM ${t.remoteActorModeration} WHERE moderation = 'Suspended'
          )
          AND NOT EXISTS (
            SELECT 1 FROM ${t.remoteActorRules} x
            WHERE x.actor_uri = ra.actor_uri AND x.severity = 'suspend'
          )
          AND (json_array_length(${allowHostsJson}) = 0 OR ra.uri_host IN (SELECT value FROM json_each(${allowHostsJson})))
          AND (json_array_length(${allowHostsJson}) = 0 OR EXISTS (
            SELECT 1 FROM json_each(${allowHostsJson}) AS allowed
            WHERE allowed.value = lower(ra.domain)
              OR (substr(lower(ra.domain), 1, length(allowed.value) + 1) = allowed.value || ':'
                AND length(ra.domain) > length(allowed.value) + 1
                AND substr(ra.domain, length(allowed.value) + 2) NOT GLOB '*[^0-9]*')
          ))
      )
    )
    AND (${upperId} = '' OR n.id < ${upperId} OR (${upperInclusive} = 1 AND n.id = ${upperId}))
),
counted AS (
  SELECT group_key, COUNT(*) AS notifications_count, MAX(id) AS newest_id,
    MIN(CASE WHEN ${lowerId} = '' OR id > ${lowerId} OR (${lowerInclusive} = 1 AND id = ${lowerId}) THEN id END) AS page_min_id
  FROM members GROUP BY group_key
),
senders AS (
  SELECT group_key, from_account_id,
    ROW_NUMBER() OVER (PARTITION BY group_key ORDER BY MAX(id) DESC) AS position
  FROM members GROUP BY group_key, from_account_id
)
SELECT c.group_key, n.id, n.kind, n.from_account_id, n.status_id, n.report_id,
  n.severance_event_id, COALESCE(n.collection_id, n.remote_collection_id) AS collection_id, n.collection_item_id, n.created_at, n.group_key AS stored_group_key, c.notifications_count,
  COALESCE(c.page_min_id, n.id) AS page_min_id,
  (SELECT from_account_id FROM senders s WHERE s.group_key = c.group_key AND s.position = 1) AS sample_1,
  (SELECT from_account_id FROM senders s WHERE s.group_key = c.group_key AND s.position = 2) AS sample_2,
  (SELECT from_account_id FROM senders s WHERE s.group_key = c.group_key AND s.position = 3) AS sample_3
FROM counted c
CROSS JOIN ${t.notifications} n ON n.id = c.newest_id`,
);
