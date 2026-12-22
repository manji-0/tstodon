-- The rules `remote_actor_domain_rules` yields, read from the actor's side:
-- each parent domain of an actor's host keys is one seek of
-- `idx_domain_blocks_domain_key`. A query that asks about the actors of its
-- candidate rows (`WHERE actor_uri = s.actor_uri`) reads a few rows for each,
-- where the other view reads every block and every actor a block covers: about
-- 9,000 rows per statement with 1,000 blocks over 1,000 cached actors, up to
-- four times per home page (`pnpm bench`). Read without an actor, this one
-- walks every remote actor; use `remote_actor_domain_rules` for that.
-- `INDEXED BY` keeps SQLite off `idx_domain_blocks_severity` when the query
-- also names severities, which reads every block of them per actor.
CREATE VIEW remote_actor_rules AS
SELECT r.actor_uri, d.id AS domain_block_id, d.severity
FROM remote_actors r
CROSS JOIN domain_blocks d INDEXED BY idx_domain_blocks_domain_key
  ON d.domain_key IN (
    WITH RECURSIVE walk(prefix, rest) AS (
      SELECT '', r.host_key
      UNION
      SELECT '', r.uri_host_key
      UNION
      SELECT prefix || substr(rest, 1, instr(rest, '.')), substr(rest, instr(rest, '.') + 1)
      FROM walk WHERE instr(rest, '.') > 0
    )
    SELECT prefix FROM walk WHERE prefix <> ''
  )
WHERE (
  (
    substr(r.host_key, 1, length(d.domain_key)) = d.domain_key
    AND NOT EXISTS (
      SELECT 1 FROM domain_blocks n
      WHERE n.domain_key > d.domain_key
        AND n.domain_key < substr(d.domain_key, 1, length(d.domain_key) - 1) || '/'
        AND substr(r.host_key, 1, length(n.domain_key)) = n.domain_key
    )
  )
  OR (
    substr(r.uri_host_key, 1, length(d.domain_key)) = d.domain_key
    AND NOT EXISTS (
      SELECT 1 FROM domain_blocks n
      WHERE n.domain_key > d.domain_key
        AND n.domain_key < substr(d.domain_key, 1, length(d.domain_key) - 1) || '/'
        AND substr(r.uri_host_key, 1, length(n.domain_key)) = n.domain_key
    )
  )
)
AND NOT EXISTS (
  SELECT 1 FROM remote_actor_domain_lifts x
  WHERE x.domain_block_id = d.id AND x.actor_uri = r.actor_uri AND x.severity = d.severity
)
UNION ALL
SELECT l.actor_uri, d.id, d.severity
FROM remote_actor_domain_limits l JOIN domain_blocks d ON d.id = l.domain_block_id
WHERE d.severity IN ('silence', 'suspend')
  AND NOT EXISTS (
    SELECT 1 FROM remote_actor_domain_lifts x
    WHERE x.domain_block_id = l.domain_block_id AND x.actor_uri = l.actor_uri AND x.severity = d.severity
  );
