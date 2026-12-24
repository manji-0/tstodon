import { and, eq } from "drizzle-orm";
import { qb } from "../builder";
import * as t from "../schema";

/**
 * Moves the cursor only from where this page started, so of two runs that
 * read the same page one advances it and the other stops.
 */
export const advanceBackfillCursor = (name: string, fromAfterId: string, toAfterId: string) =>
  qb
    .update(t.backfillCursors)
    .set({ afterId: toAfterId })
    .where(and(eq(t.backfillCursors.name, name), eq(t.backfillCursors.afterId, fromAfterId)))
    .returning({ name: t.backfillCursors.name });

export const readBackfillCursor = (name: string) =>
  qb
    .select({ after_id: t.backfillCursors.afterId })
    .from(t.backfillCursors)
    .where(eq(t.backfillCursors.name, name));
