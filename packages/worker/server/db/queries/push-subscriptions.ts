import { asc, eq, sql } from "drizzle-orm";
import { qb, statement } from "../builder";
import * as t from "../schema";

export const deletePushSubscription = statement<[id: number]>((id) =>
  qb
    .delete(t.pushSubscriptions)
    .where(eq(t.pushSubscriptions.id, id))
    .returning({ id: t.pushSubscriptions.id }),
);

export const findTokenPushSubscription = statement<[accessTokenId: string]>((accessTokenId) =>
  qb
    .select({
      id: t.pushSubscriptions.id,
      account_id: t.pushSubscriptions.accountId,
      endpoint: t.pushSubscriptions.endpoint,
      p256dh: t.pushSubscriptions.p256dh,
      auth: t.pushSubscriptions.auth,
      standard: t.pushSubscriptions.standard,
      alerts_json: t.pushSubscriptions.alertsJson,
      policy: t.pushSubscriptions.policy,
    })
    .from(t.pushSubscriptions)
    .where(eq(t.pushSubscriptions.accessTokenId, accessTokenId)),
);

export const listPushSubscriptions = statement<[accountId: string]>((accountId) =>
  qb
    .select({
      id: t.pushSubscriptions.id,
      account_id: t.pushSubscriptions.accountId,
      endpoint: t.pushSubscriptions.endpoint,
      p256dh: t.pushSubscriptions.p256dh,
      auth: t.pushSubscriptions.auth,
      standard: t.pushSubscriptions.standard,
      alerts_json: t.pushSubscriptions.alertsJson,
      policy: t.pushSubscriptions.policy,
    })
    .from(t.pushSubscriptions)
    .where(eq(t.pushSubscriptions.accountId, accountId))
    .orderBy(asc(t.pushSubscriptions.id)),
);

export const updatePushSubscriptionData = statement<
  [accessTokenId: string, alertsJson: string, policy: string, now: string]
>((accessTokenId, alertsJson, policy, now) =>
  qb
    .update(t.pushSubscriptions)
    .set({ alertsJson: sql`${alertsJson}`, policy: sql`${policy}`, updatedAt: sql`${now}` })
    .where(eq(t.pushSubscriptions.accessTokenId, accessTokenId))
    .returning({
      id: t.pushSubscriptions.id,
      account_id: t.pushSubscriptions.accountId,
      endpoint: t.pushSubscriptions.endpoint,
      p256dh: t.pushSubscriptions.p256dh,
      auth: t.pushSubscriptions.auth,
      standard: t.pushSubscriptions.standard,
      alerts_json: t.pushSubscriptions.alertsJson,
      policy: t.pushSubscriptions.policy,
    }),
);

export const upsertPushSubscription = statement<
  [
    accessTokenId: string,
    accountId: string,
    endpoint: string,
    p256dh: string,
    auth: string,
    standard: number,
    alertsJson: string,
    policy: string,
    now: string,
  ]
>(
  (
    accessTokenId,
    accountId,
    endpoint,
    p256dh,
    auth,
    standard,
    alertsJson,
    policy,
    now,
  ) => sql`INSERT OR REPLACE INTO ${t.pushSubscriptions}
  (access_token_id, account_id, endpoint, p256dh, auth, standard, alerts_json, policy, created_at, updated_at)
VALUES (${accessTokenId}, ${accountId}, ${endpoint}, ${p256dh}, ${auth}, ${standard}, ${alertsJson}, ${policy}, ${now}, ${now})
RETURNING id, account_id, endpoint, p256dh, auth, standard, alerts_json, policy`,
);
