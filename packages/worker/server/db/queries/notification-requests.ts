import { and, eq, sql } from "drizzle-orm";
import { inJsonList, qb, statement } from "../builder";
import * as t from "../schema";

export const countNotificationRequests = statement<[accountId: string]>((accountId) =>
  qb
    .select({
      requests: sql`COUNT(DISTINCT ${t.notificationRequests.fromAccountId})`.as("requests"),
      notifications: sql`COUNT(*)`.as("notifications"),
    })
    .from(t.notificationRequests)
    .where(eq(t.notificationRequests.accountId, accountId)),
);

export const deleteNotificationRequestsJson = statement<
  [accountId: string, fromAccountIdsJson: string]
>((accountId, fromAccountIdsJson) =>
  qb
    .delete(t.notificationRequests)
    .where(
      and(
        eq(t.notificationRequests.accountId, accountId),
        inJsonList(t.notificationRequests.fromAccountId, fromAccountIdsJson),
      ),
    ),
);

export const insertNotificationRequest = statement<
  [
    notificationId: string,
    accountId: string,
    fromAccountId: string,
    statusId: string | null,
    now: string,
  ]
>((notificationId, accountId, fromAccountId, statusId, now) =>
  qb
    .insert(t.notificationRequests)
    .values({
      notificationId: notificationId,
      accountId: accountId,
      fromAccountId: fromAccountId,
      statusId: statusId,
      createdAt: now,
    })
    .onConflictDoNothing({ target: t.notificationRequests.notificationId }),
);
