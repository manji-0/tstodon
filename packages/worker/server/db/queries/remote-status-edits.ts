import { desc, eq, sql } from "drizzle-orm";
import { qb, statement } from "../builder";
import * as t from "../schema";

export const insertRemoteStatusEdit = statement<
  [id: string, statusId: string, snapshotJson: string, createdAt: string]
>((id, statusId, snapshotJson, createdAt) =>
  qb
    .insert(t.remoteStatusEdits)
    .values({ id: id, statusId: statusId, snapshotJson: snapshotJson, createdAt: createdAt }),
);

export const listRemoteStatusEditSnapshots = statement<[statusId: string]>((statusId) =>
  qb
    .select({
      snapshot_json: t.remoteStatusEdits.snapshotJson,
      created_at: t.remoteStatusEdits.createdAt,
    })
    .from(t.remoteStatusEdits)
    .where(eq(t.remoteStatusEdits.statusId, statusId))
    .orderBy(desc(t.remoteStatusEdits.createdAt), desc(t.remoteStatusEdits.id)),
);

/**
 * Fails the batch it runs in when the row no longer holds the version last
 * edited at $2 (NULL: never edited, which an empty edited_at reads as too):
 * the row it then selects has no status_id, which the NOT NULL constraint
 * refuses. It writes nothing when the version is the expected one, or when
 * the row is gone.
 */
export const refuseReplacedRemoteStatus = statement<
  [statusId: string, expectedEditedAt: string | null]
>(
  (
    statusId,
    expectedEditedAt,
  ) => sql`INSERT INTO ${t.remoteStatusEdits} (id, status_id, snapshot_json, created_at)
SELECT 'refused', NULL, '', ''
FROM ${t.remoteStatuses}
WHERE id = ${statusId} AND NULLIF(edited_at, '') IS NOT ${expectedEditedAt}`,
);
