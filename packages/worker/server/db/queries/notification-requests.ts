import { and, eq, sql } from "drizzle-orm";
import { inJsonList, qb } from "../builder";
import * as t from "../schema";

export const countNotificationRequests = (accountId: string) =>
  qb
    .select({
      requests: sql`COUNT(DISTINCT ${t.notificationRequests.fromAccountId})`.as("requests"),
      notifications: sql`COUNT(*)`.as("notifications"),
    })
    .from(t.notificationRequests)
    .where(eq(t.notificationRequests.accountId, accountId));

export const deleteNotificationRequestsJson = (accountId: string, fromAccountIdsJson: string) =>
  qb
    .delete(t.notificationRequests)
    .where(
      and(
        eq(t.notificationRequests.accountId, accountId),
        inJsonList(t.notificationRequests.fromAccountId, fromAccountIdsJson),
      ),
    );

export const insertNotificationRequest = (
  notificationId: string,
  accountId: string,
  fromAccountId: string,
  statusId: string | null,
  now: string,
) =>
  qb
    .insert(t.notificationRequests)
    .values({
      notificationId: notificationId,
      accountId: accountId,
      fromAccountId: fromAccountId,
      statusId: statusId,
      createdAt: now,
    })
    .onConflictDoNothing({ target: t.notificationRequests.notificationId });
