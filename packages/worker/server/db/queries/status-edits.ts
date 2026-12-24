import { desc, eq } from "drizzle-orm";
import { qb } from "../builder";
import * as t from "../schema";

export const insertStatusEdit = (
  id: string,
  statusId: string,
  snapshotJson: string,
  createdAt: string,
) =>
  qb
    .insert(t.statusEdits)
    .values({ id: id, statusId: statusId, snapshotJson: snapshotJson, createdAt: createdAt });

export const listStatusEditSnapshots = (statusId: string) =>
  qb
    .select({ snapshot_json: t.statusEdits.snapshotJson, created_at: t.statusEdits.createdAt })
    .from(t.statusEdits)
    .where(eq(t.statusEdits.statusId, statusId))
    .orderBy(desc(t.statusEdits.createdAt), desc(t.statusEdits.id));
