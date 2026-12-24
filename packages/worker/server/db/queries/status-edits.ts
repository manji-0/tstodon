import { desc, eq } from "drizzle-orm";
import { qb, statement } from "../builder";
import * as t from "../schema";

export const insertStatusEdit = statement<
  [id: string, statusId: string, snapshotJson: string, createdAt: string]
>((id, statusId, snapshotJson, createdAt) =>
  qb
    .insert(t.statusEdits)
    .values({ id: id, statusId: statusId, snapshotJson: snapshotJson, createdAt: createdAt }),
);

export const listStatusEditSnapshots = statement<[statusId: string]>((statusId) =>
  qb
    .select({ snapshot_json: t.statusEdits.snapshotJson, created_at: t.statusEdits.createdAt })
    .from(t.statusEdits)
    .where(eq(t.statusEdits.statusId, statusId))
    .orderBy(desc(t.statusEdits.createdAt), desc(t.statusEdits.id)),
);
