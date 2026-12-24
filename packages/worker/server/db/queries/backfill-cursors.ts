import { and, eq, sql } from "drizzle-orm";
import { qb, statement } from "../builder";
import * as t from "../schema";

/**
 * Moves the cursor only from where this page started, so of two runs that
 * read the same page one advances it and the other stops.
 */
export const advanceBackfillCursor = statement<
  [name: string, fromAfterId: string, toAfterId: string]
>((name, fromAfterId, toAfterId) =>
  qb
    .update(t.backfillCursors)
    .set({ afterId: sql`${toAfterId}` })
    .where(and(eq(t.backfillCursors.name, name), eq(t.backfillCursors.afterId, fromAfterId)))
    .returning({ name: t.backfillCursors.name }),
);

export const readBackfillCursor = statement<[name: string]>((name) =>
  qb
    .select({ after_id: t.backfillCursors.afterId })
    .from(t.backfillCursors)
    .where(eq(t.backfillCursors.name, name)),
);
