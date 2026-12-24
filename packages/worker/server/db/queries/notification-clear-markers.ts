import { sql } from "drizzle-orm";
import { qb, statement } from "../builder";
import * as t from "../schema";

export const clearNotifications = statement<[accountId: string, clearedAt: string]>(
  (accountId, clearedAt) =>
    qb
      .insert(t.notificationClearMarkers)
      .values({ accountId: accountId, clearedAt: clearedAt })
      .onConflictDoUpdate({
        target: t.notificationClearMarkers.accountId,
        set: { clearedAt: sql`excluded.cleared_at` },
      }),
);
