import { and, eq, sql } from "drizzle-orm";
import { inJsonList, qb, statement } from "../builder";
import * as t from "../schema";

/**
 * Drop the senders' request groups once their last held notification is gone.
 */
export const deleteEmptyNotificationRequestGroupsJson = statement<
  [accountId: string, fromAccountIdsJson: string]
>((accountId, fromAccountIdsJson) =>
  qb.delete(t.notificationRequestGroups).where(
    and(
      eq(t.notificationRequestGroups.accountId, accountId),
      inJsonList(t.notificationRequestGroups.fromAccountId, fromAccountIdsJson),
      sql`NOT EXISTS (
    SELECT 1 FROM notification_requests n
    WHERE n.account_id = ${t.notificationRequestGroups.accountId}
      AND n.from_account_id = ${t.notificationRequestGroups.fromAccountId}
  )`,
    ),
  ),
);

/**
 * The senders whose requests the ids name, by request id. A group whose held
 * notifications are all gone names no request, as `findNotificationRequest`
 * finds none for it.
 */
export const listNotificationRequestSendersJson = statement<[accountId: string, idsJson: string]>(
  (accountId, idsJson) =>
    qb
      .select({ from_account_id: t.notificationRequestGroups.fromAccountId })
      .from(t.notificationRequestGroups)
      .where(
        and(
          eq(t.notificationRequestGroups.accountId, accountId),
          inJsonList(t.notificationRequestGroups.id, idsJson),
          sql`EXISTS (
    SELECT 1 FROM notification_requests n
    WHERE n.account_id = ${t.notificationRequestGroups.accountId} AND n.from_account_id = ${t.notificationRequestGroups.fromAccountId}
  )`,
        ),
      ),
);

export const purgeRemoteActorRequestGroups = statement<[remoteAccountId: string]>(
  (remoteAccountId) =>
    qb
      .delete(t.notificationRequestGroups)
      .where(eq(t.notificationRequestGroups.fromAccountId, remoteAccountId)),
);
