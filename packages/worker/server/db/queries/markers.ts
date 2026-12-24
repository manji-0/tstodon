import { and, eq, sql } from "drizzle-orm";
import { qb, statement } from "../builder";
import * as t from "../schema";

export const getMarkersByTimelines = statement<
  [accountId: string, timelineA: string, timelineB: string]
>((accountId, timelineA, timelineB) =>
  qb
    .select({
      account_id: t.markers.accountId,
      timeline: t.markers.timeline,
      last_read_id: t.markers.lastReadId,
      version: t.markers.version,
      updated_at: t.markers.updatedAt,
    })
    .from(t.markers)
    .where(
      and(
        eq(t.markers.accountId, accountId),
        sql`${t.markers.timeline} IN (${timelineA}, ${timelineB})`,
      ),
    ),
);

export const upsertMarker = statement<
  [accountId: string, timeline: string, lastReadId: string, updatedAt: string]
>((accountId, timeline, lastReadId, updatedAt) =>
  qb
    .insert(t.markers)
    .values({
      accountId: accountId,
      timeline: timeline,
      lastReadId: lastReadId,
      version: 1,
      updatedAt: updatedAt,
    })
    .onConflictDoUpdate({
      target: [t.markers.accountId, t.markers.timeline],
      set: {
        lastReadId: sql`excluded.last_read_id`,
        version: sql`${t.markers.version} + 1`,
        updatedAt: sql`excluded.updated_at`,
      },
    }),
);
