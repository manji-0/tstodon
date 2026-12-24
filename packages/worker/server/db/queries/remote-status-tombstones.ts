import { sql } from "drizzle-orm";
import { statement } from "../builder";
import * as t from "../schema";

/**
 * Fails the batch it runs in when the author deleted the status `objectUri`
 * (remote_status_tombstones, Mastodon's `tombstone_exists?`): the row it then
 * selects has no actor_uri, which the NOT NULL constraint refuses. It writes
 * nothing otherwise. Run in the batch that stores the status, so a `Delete`
 * handled at the same time either finds the status to remove or buries it
 * before it is stored.
 */
export const refuseBuriedRemoteStatus = statement<[objectUri: string]>(
  (objectUri) => sql`INSERT INTO ${t.remoteStatusTombstones} (object_uri, actor_uri, created_at)
SELECT object_uri, NULL, created_at
FROM ${t.remoteStatusTombstones}
WHERE object_uri = ${objectUri}`,
);
