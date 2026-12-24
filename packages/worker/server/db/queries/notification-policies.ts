import { eq, sql } from "drizzle-orm";
import { qb, statement } from "../builder";
import * as t from "../schema";

export const findNotificationPolicy = statement<[accountId: string]>((accountId) =>
  qb
    .select({
      account_id: t.notificationPolicies.accountId,
      for_not_following: t.notificationPolicies.forNotFollowing,
      for_not_followers: t.notificationPolicies.forNotFollowers,
      for_new_accounts: t.notificationPolicies.forNewAccounts,
      for_private_mentions: t.notificationPolicies.forPrivateMentions,
      for_limited_accounts: t.notificationPolicies.forLimitedAccounts,
      for_bots: t.notificationPolicies.forBots,
    })
    .from(t.notificationPolicies)
    .where(eq(t.notificationPolicies.accountId, accountId)),
);

export const upsertNotificationPolicy = statement<
  [
    accountId: string,
    forNotFollowing: string,
    forNotFollowers: string,
    forNewAccounts: string,
    forPrivateMentions: string,
    forLimitedAccounts: string,
    forBots: string,
    now: string,
  ]
>(
  (
    accountId,
    forNotFollowing,
    forNotFollowers,
    forNewAccounts,
    forPrivateMentions,
    forLimitedAccounts,
    forBots,
    now,
  ) =>
    qb
      .insert(t.notificationPolicies)
      .values({
        accountId: accountId,
        forNotFollowing: forNotFollowing,
        forNotFollowers: forNotFollowers,
        forNewAccounts: forNewAccounts,
        forPrivateMentions: forPrivateMentions,
        forLimitedAccounts: forLimitedAccounts,
        forBots: forBots,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: t.notificationPolicies.accountId,
        set: {
          forNotFollowing: sql`${forNotFollowing}`,
          forNotFollowers: sql`${forNotFollowers}`,
          forNewAccounts: sql`${forNewAccounts}`,
          forPrivateMentions: sql`${forPrivateMentions}`,
          forLimitedAccounts: sql`${forLimitedAccounts}`,
          forBots: sql`${forBots}`,
          updatedAt: sql`${now}`,
        },
      }),
);
