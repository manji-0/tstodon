import { and, asc, eq, gt, isNull, or, sql } from "drizzle-orm";
import { inJsonList, qb, statement } from "../builder";
import * as t from "../schema";

export const deleteMute = statement<[accountId: string, targetActorUri: string]>(
  (accountId, targetActorUri) =>
    qb
      .delete(t.mutes)
      .where(and(eq(t.mutes.accountId, accountId), eq(t.mutes.targetActorUri, targetActorUri)))
      .returning({ target_actor_uri: t.mutes.targetActorUri }),
);

/**
 * One equality branch per target column, so each uses an index instead of an
 * OR that reads every mute of the account.
 */
export const findActiveMute = statement<[accountId: string, target: string, now: string]>(
  (accountId, target, now) => sql`SELECT notifications, expires_at FROM ${t.mutes}
WHERE account_id = ${accountId} AND target_actor_uri = ${target}
  AND (expires_at IS NULL OR expires_at > ${now})
UNION ALL
SELECT notifications, expires_at FROM ${t.mutes}
WHERE account_id = ${accountId} AND target_account_id = ${target}
  AND (expires_at IS NULL OR expires_at > ${now})
LIMIT 1`,
);

export const findActiveMutesOfTargetsJson = statement<
  [accountId: string, targetsJson: string, now: string]
>((accountId, targetsJson, now) =>
  qb
    .select({
      target_account_id: t.mutes.targetAccountId,
      target_actor_uri: t.mutes.targetActorUri,
      notifications: t.mutes.notifications,
      expires_at: t.mutes.expiresAt,
    })
    .from(t.mutes)
    .where(
      and(
        eq(t.mutes.accountId, accountId),
        or(
          inJsonList(t.mutes.targetAccountId, targetsJson),
          inJsonList(t.mutes.targetActorUri, targetsJson),
        ),
        or(isNull(t.mutes.expiresAt), gt(t.mutes.expiresAt, now)),
      ),
    ),
);

export const listMutersOfActor = statement<
  [targetActorUri: string, afterAccountId: string, limit: number]
>((targetActorUri, afterAccountId, limit) =>
  qb
    .select({
      account_id: t.mutes.accountId,
      notifications: t.mutes.notifications,
      expires_at: t.mutes.expiresAt,
    })
    .from(t.mutes)
    .where(and(eq(t.mutes.targetActorUri, targetActorUri), gt(t.mutes.accountId, afterAccountId)))
    .orderBy(asc(t.mutes.accountId))
    .limit(limit),
);

export const purgeRemoteActorMutes = statement<[actorUri: string]>((actorUri) =>
  qb.delete(t.mutes).where(eq(t.mutes.targetActorUri, actorUri)),
);

export const upsertMute = statement<
  [
    id: string,
    accountId: string,
    targetAccountId: string | null,
    targetActorUri: string,
    notifications: number,
    expiresAt: string | null,
    createdAt: string,
  ]
>((id, accountId, targetAccountId, targetActorUri, notifications, expiresAt, createdAt) =>
  qb
    .insert(t.mutes)
    .values({
      id: id,
      accountId: accountId,
      targetAccountId: targetAccountId,
      targetActorUri: targetActorUri,
      notifications: notifications,
      expiresAt: expiresAt,
      createdAt: createdAt,
    })
    .onConflictDoUpdate({
      target: [t.mutes.accountId, t.mutes.targetActorUri],
      set: {
        targetAccountId: sql`excluded.target_account_id`,
        notifications: sql`excluded.notifications`,
        expiresAt: sql`excluded.expires_at`,
      },
    }),
);
