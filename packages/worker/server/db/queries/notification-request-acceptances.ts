import { and, eq, sql } from "drizzle-orm";
import { qb, statement } from "../builder";
import * as t from "../schema";

export const hasNotificationAcceptance = statement<[accountId: string, fromAccountId: string]>(
  (accountId, fromAccountId) =>
    qb
      .select({ from_account_id: t.notificationRequestAcceptances.fromAccountId })
      .from(t.notificationRequestAcceptances)
      .where(
        and(
          eq(t.notificationRequestAcceptances.accountId, accountId),
          eq(t.notificationRequestAcceptances.fromAccountId, fromAccountId),
        ),
      ),
);

export const insertNotificationAcceptancesJson = statement<
  [accountId: string, fromAccountIdsJson: string, now: string]
>(
  (
    accountId,
    fromAccountIdsJson,
    now,
  ) => sql`INSERT INTO ${t.notificationRequestAcceptances} (account_id, from_account_id, accepted_at)
SELECT ${accountId}, value, ${now} FROM json_each(${fromAccountIdsJson}) WHERE true
ON CONFLICT(account_id, from_account_id) DO UPDATE SET accepted_at = excluded.accepted_at`,
);

export const purgeRemoteActorRequestAcceptances = statement<[remoteAccountId: string]>(
  (remoteAccountId) =>
    qb
      .delete(t.notificationRequestAcceptances)
      .where(eq(t.notificationRequestAcceptances.fromAccountId, remoteAccountId)),
);
