import { eq } from "drizzle-orm";
import { qb } from "../builder";
import * as t from "../schema";

export const findNotificationPolicy = (accountId: string) =>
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
    .where(eq(t.notificationPolicies.accountId, accountId));

export const upsertNotificationPolicy = (
  accountId: string,
  forNotFollowing: string,
  forNotFollowers: string,
  forNewAccounts: string,
  forPrivateMentions: string,
  forLimitedAccounts: string,
  forBots: string,
  now: string,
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
        forNotFollowing: forNotFollowing,
        forNotFollowers: forNotFollowers,
        forNewAccounts: forNewAccounts,
        forPrivateMentions: forPrivateMentions,
        forLimitedAccounts: forLimitedAccounts,
        forBots: forBots,
        updatedAt: now,
      },
    });
