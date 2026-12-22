-- Indexes no statement reads. Each write to these tables also wrote the entry,
-- which D1 bills as a row written: `idx_remote_statuses_visibility_published`
-- one per remote status an inbox stores, the others one per block, mute,
-- endorsement, remote favourite or remote boost. Dropping them changes no
-- query plan of the statements the test suite prepares. Pages of remote
-- statuses go by id (`idx_remote_statuses_visibility_id`), and the lists of the
-- other tables start from an account, a status or an actor. The shortcode's
-- UNIQUE constraint has an index of its own.
-- void:allow-destructive
-- Only indexes are dropped; no row is.
DROP INDEX idx_remote_statuses_visibility_published;
DROP INDEX idx_remote_favourites_id;
DROP INDEX idx_remote_announces_id;
DROP INDEX idx_blocks_id;
DROP INDEX idx_mutes_id;
DROP INDEX idx_endorsements_id;
DROP INDEX idx_custom_emojis_shortcode;

-- The foreign keys of a notification about a collection had no index, so
-- deleting a collection, local or remote, read every notification. Partial:
-- other notifications write no entry.
CREATE INDEX idx_notifications_collection
  ON notifications (collection_id) WHERE collection_id IS NOT NULL;
CREATE INDEX idx_notifications_remote_collection
  ON notifications (remote_collection_id) WHERE remote_collection_id IS NOT NULL;
