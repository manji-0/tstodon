import { sql } from "drizzle-orm";
import { qb } from "../builder";
import * as t from "../schema";

export const dismissNotification = (accountId: string, notificationId: string, createdAt: string) =>
  qb
    .insert(t.notificationDismissals)
    .values({ accountId: accountId, notificationId: notificationId, createdAt: createdAt })
    .onConflictDoNothing({
      target: [t.notificationDismissals.accountId, t.notificationDismissals.notificationId],
    });

/**
 * Every notification a group key names, as Mastodon's `by_group_key`: blocked,
 * muted and unavailable senders included. An `ungrouped-<id>` key names its
 * notification, held or not; another key the notifications that stored it.
 * Each arm finds its rows through an index: by id, or by stored key.
 */
export const dismissNotificationGroup = (
  accountId: string,
  createdAt: string,
  notificationId: string,
  groupKey: string,
) => sql`INSERT INTO ${t.notificationDismissals} (account_id, notification_id, created_at)
SELECT ${accountId}, n.id, ${createdAt} FROM ${t.notifications} n
WHERE n.account_id = ${accountId} AND n.id = ${notificationId}
UNION ALL
SELECT ${accountId}, n.id, ${createdAt} FROM ${t.notifications} n
WHERE n.account_id = ${accountId} AND n.group_key = ${groupKey}
ON CONFLICT(account_id, notification_id) DO NOTHING`;

/**
 * Hide the notifications the senders' requests hold, before the requests go.
 */
export const dismissNotificationRequestsJson = (
  accountId: string,
  fromAccountIdsJson: string,
  createdAt: string,
) => sql`INSERT INTO ${t.notificationDismissals} (account_id, notification_id, created_at)
SELECT r.account_id, r.notification_id, ${createdAt} FROM ${t.notificationRequests} r
JOIN ${t.notifications} n ON n.id = r.notification_id AND n.account_id = r.account_id
WHERE r.account_id = ${accountId} AND r.from_account_id IN (SELECT value FROM json_each(${fromAccountIdsJson}))
ON CONFLICT(account_id, notification_id) DO NOTHING`;

export const purgeRemoteActorNotificationDismissals = (actorUri: string) =>
  qb
    .delete(t.notificationDismissals)
    .where(
      sql`${t.notificationDismissals.notificationId} IN (SELECT id FROM notifications WHERE from_actor_uri = ${actorUri})`,
    );
