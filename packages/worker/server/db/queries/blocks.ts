import { and, asc, eq, gt, or, sql } from "drizzle-orm";
import { inJsonList, qb, statement } from "../builder";
import * as t from "../schema";

export const deleteBlock = statement<[blockerAccountId: string, targetActorUri: string]>(
  (blockerAccountId, targetActorUri) =>
    qb
      .delete(t.blocks)
      .where(
        and(
          eq(t.blocks.blockerAccountId, blockerAccountId),
          eq(t.blocks.targetActorUri, targetActorUri),
        ),
      )
      .returning({ id: t.blocks.id }),
);

/**
 * One equality branch per target column, so each uses an index instead of an
 * OR that reads every block of the blocker.
 */
export const findBlock = statement<[actorAccountId: string, target: string]>(
  (actorAccountId, target) => sql`SELECT 1 AS present FROM ${t.blocks}
WHERE blocker_account_id = ${actorAccountId} AND target_actor_uri = ${target}
UNION ALL
SELECT 1 AS present FROM ${t.blocks}
WHERE blocker_account_id = ${actorAccountId} AND target_account_id = ${target}
LIMIT 1`,
);

export const findBlockersOfTargetJson = statement<[blockerIdsJson: string, target: string]>(
  (blockerIdsJson, target) =>
    qb
      .select({ blocker_account_id: t.blocks.blockerAccountId })
      .from(t.blocks)
      .where(
        and(
          inJsonList(t.blocks.blockerAccountId, blockerIdsJson),
          or(eq(t.blocks.targetAccountId, target), eq(t.blocks.targetActorUri, target)),
        ),
      ),
);

/**
 * Each target is a local account id or an actor URI, matched as `findBlock` matches one.
 */
export const findBlocksOfTargetsJson = statement<[actorAccountId: string, targetsJson: string]>(
  (actorAccountId, targetsJson) =>
    qb
      .select({
        target_account_id: t.blocks.targetAccountId,
        target_actor_uri: t.blocks.targetActorUri,
      })
      .from(t.blocks)
      .where(
        and(
          eq(t.blocks.blockerAccountId, actorAccountId),
          or(
            inJsonList(t.blocks.targetAccountId, targetsJson),
            inJsonList(t.blocks.targetActorUri, targetsJson),
          ),
        ),
      ),
);

export const findSilencingOfAnyJson = statement<
  [accountId: string, targetsJson: string, now: string]
>(
  (accountId, targetsJson, now) => sql`SELECT 1 AS present FROM ${t.blocks}
WHERE blocker_account_id = ${accountId}
  AND (target_account_id IN (SELECT value FROM json_each(${targetsJson}))
    OR target_actor_uri IN (SELECT value FROM json_each(${targetsJson})))
UNION ALL
SELECT 1 AS present FROM ${t.mutes}
WHERE account_id = ${accountId} AND notifications = 1
  AND (target_account_id IN (SELECT value FROM json_each(${targetsJson}))
    OR target_actor_uri IN (SELECT value FROM json_each(${targetsJson})))
  AND (expires_at IS NULL OR expires_at > ${now})
LIMIT 1`,
);

/**
 * Which of the local accounts $2 and remote actors $3 block the viewer: `author` is an account id or an actor URI.
 */
export const listAuthorsBlockingViewerJson = statement<
  [viewerId: string, accountIdsJson: string, actorUrisJson: string]
>(
  (
    viewerId,
    accountIdsJson,
    actorUrisJson,
  ) => sql`SELECT blocker_account_id AS author FROM ${t.blocks}
WHERE target_account_id = ${viewerId}
  AND blocker_account_id IN (SELECT value FROM json_each(${accountIdsJson}))
UNION ALL
SELECT actor_uri AS author FROM ${t.remoteBlocks}
WHERE account_id = ${viewerId}
  AND actor_uri IN (SELECT value FROM json_each(${actorUrisJson}))`,
);

export const listBlockersOfActor = statement<
  [targetActorUri: string, afterAccountId: string, limit: number]
>((targetActorUri, afterAccountId, limit) =>
  qb
    .select({ account_id: sql`${t.blocks.blockerAccountId}`.as("account_id") })
    .from(t.blocks)
    .where(
      and(
        eq(t.blocks.targetActorUri, targetActorUri),
        gt(t.blocks.blockerAccountId, afterAccountId),
      ),
    )
    .orderBy(asc(t.blocks.blockerAccountId))
    .limit(limit),
);

/**
 * What `StatusFilter#filter_state_for_quote` asks of the viewer and each quoted author: `target` is a local account id or a remote actor URI.
 */
export const listQuoteFilterRelationsJson = statement<
  [viewerId: string, accountIdsJson: string, actorUrisJson: string, now: string]
>(
  (
    viewerId,
    accountIdsJson,
    actorUrisJson,
    now,
  ) => sql`SELECT 'blocking' AS relation, COALESCE(target_account_id, target_actor_uri) AS target FROM ${t.blocks}
WHERE blocker_account_id = ${viewerId}
  AND (target_account_id IN (SELECT value FROM json_each(${accountIdsJson}))
    OR target_actor_uri IN (SELECT value FROM json_each(${actorUrisJson})))
UNION ALL
SELECT 'muting' AS relation, COALESCE(target_account_id, target_actor_uri) AS target FROM ${t.mutes}
WHERE account_id = ${viewerId}
  AND (target_account_id IN (SELECT value FROM json_each(${accountIdsJson}))
    OR target_actor_uri IN (SELECT value FROM json_each(${actorUrisJson})))
  AND (expires_at IS NULL OR expires_at > ${now})
UNION ALL
SELECT 'domain_blocking' AS relation, remote_actors.actor_uri AS target FROM ${t.remoteActors}
WHERE remote_actors.actor_uri IN (SELECT value FROM json_each(${actorUrisJson}))
  AND EXISTS (
    SELECT 1 FROM ${t.accountDomainBlocks}
    WHERE account_domain_blocks.account_id = ${viewerId}
      AND account_domain_blocks.domain IN (remote_actors.host, remote_actors.uri_host)
  )`,
);

export const purgeRemoteActorBlocks = statement<[actorUri: string]>((actorUri) =>
  qb.delete(t.blocks).where(eq(t.blocks.targetActorUri, actorUri)),
);

export const upsertBlock = statement<
  [
    id: string,
    blockerAccountId: string,
    targetAccountId: string | null,
    targetActorUri: string,
    createdAt: string,
  ]
>((id, blockerAccountId, targetAccountId, targetActorUri, createdAt) =>
  qb
    .insert(t.blocks)
    .values({
      id: id,
      blockerAccountId: blockerAccountId,
      targetAccountId: targetAccountId,
      targetActorUri: targetActorUri,
      createdAt: createdAt,
    })
    .onConflictDoUpdate({
      target: [t.blocks.blockerAccountId, t.blocks.targetActorUri],
      set: { targetAccountId: sql`excluded.target_account_id` },
    })
    .returning({ id: t.blocks.id }),
);
