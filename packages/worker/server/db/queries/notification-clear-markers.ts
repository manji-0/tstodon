import { sql } from "drizzle-orm";
import { qb } from "../builder";
import * as t from "../schema";

export const clearNotifications = (accountId: string, clearedAt: string) =>
  qb
    .insert(t.notificationClearMarkers)
    .values({ accountId: accountId, clearedAt: clearedAt })
    .onConflictDoUpdate({
      target: t.notificationClearMarkers.accountId,
      set: { clearedAt: sql`excluded.cleared_at` },
    });
