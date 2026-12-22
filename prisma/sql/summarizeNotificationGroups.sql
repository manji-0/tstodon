-- @param {String} $1:accountId
-- @param {String} $2:now
-- @param {String} $3:groupsJson
-- @param {String} $4:allowHostsJson
-- @param {String} $5:upperId
-- @param {Int} $6:upperInclusive
-- @param {String} $7:lowerId
-- @param {Int} $8:lowerInclusive
-- Each group of `groupsJson` (`[{"key", "id"}]` for an ungrouped key,
-- `[{"key"}]` for a stored one) as Mastodon's `load_groups_data`: its newest
-- visible notification, count and three newest distinct senders up to the
-- range's upper end, and its oldest notification from the range's lower end.
-- An empty `upperId` or `lowerId` leaves that end open. Members are found by
-- id or by stored key through indexes and read once. A group with no visible
-- member has no row.
WITH
groups AS (
  SELECT json_extract(value, '$.key') AS group_key,
    json_extract(value, '$.id') AS notification_id
  FROM json_each($3)
),
candidates AS MATERIALIZED (
  SELECT g.group_key, n.id FROM groups g
    CROSS JOIN notifications n ON n.id = g.notification_id AND n.account_id = $1
  UNION ALL
  SELECT g.group_key, n.id FROM groups g
    CROSS JOIN notifications n ON n.account_id = $1 AND n.group_key = g.group_key
    WHERE g.notification_id IS NULL
),
members AS MATERIALIZED (
  SELECT c.group_key, n.id, n.from_account_id
  FROM candidates c CROSS JOIN notifications n ON n.id = c.id
  WHERE n.account_id = $1
    AND +n.created_at > COALESCE(
      (SELECT cleared_at FROM notification_clear_markers WHERE account_id = $1), ''
    )
    AND n.id NOT IN (SELECT notification_id FROM notification_dismissals WHERE account_id = $1)
    AND n.from_account_id NOT IN (
      SELECT target_account_id FROM blocks
        WHERE blocker_account_id = $1 AND target_account_id IS NOT NULL
      UNION
      SELECT blocker_account_id FROM blocks
        WHERE target_account_id = $1 AND blocker_account_id IS NOT NULL
      UNION
      SELECT target_account_id FROM mutes
        WHERE account_id = $1 AND target_account_id IS NOT NULL AND notifications != 0
          AND (expires_at IS NULL OR expires_at > $2)
    )
    AND COALESCE(n.from_actor_uri, '') NOT IN (
      SELECT target_actor_uri FROM blocks WHERE blocker_account_id = $1
      UNION
      SELECT target_actor_uri FROM mutes
        WHERE account_id = $1 AND notifications != 0
          AND (expires_at IS NULL OR expires_at > $2)
    )
    -- The sender is available, as `availableAccountIds` decides it.
    AND (
      EXISTS (
        SELECT 1 FROM accounts a
        WHERE a.id = n.from_account_id
          AND a.id NOT IN (SELECT account_id FROM account_moderation WHERE moderation = 'Suspended')
      )
      OR EXISTS (
        SELECT 1 FROM remote_actors ra
        WHERE ra.actor_uri = n.from_actor_uri
          AND ra.actor_uri NOT IN (
            SELECT actor_uri FROM remote_actor_moderation WHERE moderation = 'Suspended'
          )
          AND NOT EXISTS (
            SELECT 1 FROM remote_actor_rules x
            WHERE x.actor_uri = ra.actor_uri AND x.severity = 'suspend'
          )
          AND (json_array_length($4) = 0 OR ra.uri_host IN (SELECT value FROM json_each($4)))
          AND (json_array_length($4) = 0 OR EXISTS (
            SELECT 1 FROM json_each($4) AS allowed
            WHERE allowed.value = lower(ra.domain)
              OR (substr(lower(ra.domain), 1, length(allowed.value) + 1) = allowed.value || ':'
                AND length(ra.domain) > length(allowed.value) + 1
                AND substr(ra.domain, length(allowed.value) + 2) NOT GLOB '*[^0-9]*')
          ))
      )
    )
    AND ($5 = '' OR n.id < $5 OR ($6 = 1 AND n.id = $5))
),
counted AS (
  SELECT group_key, COUNT(*) AS notifications_count, MAX(id) AS newest_id,
    MIN(CASE WHEN $7 = '' OR id > $7 OR ($8 = 1 AND id = $7) THEN id END) AS page_min_id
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
CROSS JOIN notifications n ON n.id = c.newest_id
