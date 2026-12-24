import { eq, sql } from "drizzle-orm";
import { inJsonList, qb, statement } from "../builder";
import * as t from "../schema";

export const deleteAccountModeration = statement<[accountId: string]>((accountId) =>
  qb
    .delete(t.accountModeration)
    .where(eq(t.accountModeration.accountId, accountId))
    .returning({ account_id: t.accountModeration.accountId }),
);

export const findAccountModeration = statement<[accountId: string]>((accountId) =>
  qb
    .select({ moderation: t.accountModeration.moderation })
    .from(t.accountModeration)
    .where(eq(t.accountModeration.accountId, accountId))
    .limit(1),
);

export const listAccountModerations = statement<[idsJson: string]>((idsJson) =>
  qb
    .select({
      account_id: t.accountModeration.accountId,
      moderation: t.accountModeration.moderation,
    })
    .from(t.accountModeration)
    .where(inJsonList(t.accountModeration.accountId, idsJson)),
);

/**
 * Mastodon's `StatusFilter#silenced_account?`: the authors among the local accounts of $2 and
 * the remote actors of $3 that are silenced and that the viewer ($1, '' when anonymous) does not
 * follow (accepted), nor is. A remote actor is silenced on its own or by a silence of its
 * account domain or its URI's host, as `RemoteActor.onAnyHost`. Each host follows its most
 * specific rule, as Mastodon's `DomainBlock.rule_for`: the host and each domain above it
 * (`domain_variants`) are sought by key, a block's domain being stored lower case (`Hostname`), and the longest one found decides. A silence made while the actor was known
 * keeps it silenced under a narrower rule, as Mastodon's `silenced_at` (`remote_actor_domain_limits`). An
 * admin's unsilence of the actor lifts a block's silence until the block is applied again
 * (`remote_actor_domain_lifts`).
 * Suspension is not checked here: a suspended author's status is not rendered at all.
 */
export const listUnfollowedSilencedAuthorsJson = statement<
  [viewerId: string, accountIdsJson: string, actorUrisJson: string]
>(
  (
    viewerId,
    accountIdsJson,
    actorUrisJson,
  ) => sql`SELECT m.account_id AS author FROM ${t.accountModeration} AS m
WHERE m.account_id IN (SELECT value FROM json_each(${accountIdsJson}))
  AND m.moderation = 'Silenced'
  AND m.account_id <> ${viewerId}
  AND NOT EXISTS (
    SELECT 1 FROM ${t.follows} AS f
    WHERE f.follower_account_id = ${viewerId} AND f.target_account_id = m.account_id
      AND f.kind = 'Accepted'
  )
UNION ALL
SELECT r.actor_uri AS author FROM ${t.remoteActors} AS r
WHERE r.actor_uri IN (SELECT value FROM json_each(${actorUrisJson}))
  AND (
    EXISTS (
      SELECT 1 FROM ${t.remoteActorModeration} AS am
      WHERE am.actor_uri = r.actor_uri AND am.moderation = 'Silenced'
    )
    OR EXISTS (
      SELECT 1 FROM ${t.remoteActorDomainLimits} AS l
      JOIN ${t.domainBlocks} AS b ON b.id = l.domain_block_id
      WHERE l.actor_uri = r.actor_uri AND b.severity = 'silence'
        AND NOT EXISTS (
          SELECT 1 FROM ${t.remoteActorDomainLifts} AS x
          WHERE x.domain_block_id = b.id AND x.actor_uri = r.actor_uri AND x.severity = 'silence'
        )
    )
    OR 'silence' IN (
      SELECT (
        SELECT CASE WHEN EXISTS (
          SELECT 1 FROM ${t.remoteActorDomainLifts} AS x
          WHERE x.domain_block_id = d.id AND x.actor_uri = r.actor_uri AND x.severity = d.severity
        ) THEN 'noop' ELSE d.severity END
        FROM ${t.domainBlocks} AS d
        WHERE d.domain IN (
          WITH RECURSIVE variants(domain) AS (
            SELECT hosts.host
            UNION ALL
            SELECT substr(domain, instr(domain, '.') + 1) FROM variants WHERE instr(domain, '.') > 0
          )
          SELECT domain FROM variants
        )
        ORDER BY length(d.domain) DESC
        LIMIT 1
      )
      FROM (SELECT r.host AS host UNION ALL SELECT r.uri_host) AS hosts
    )
  )
  AND NOT EXISTS (
    SELECT 1 FROM ${t.outboundFollows} AS o
    WHERE o.account_id = ${viewerId} AND o.actor_uri = r.actor_uri AND o.state = 'Accepted'
  )`,
);

export const upsertAccountModeration = statement<
  [accountId: string, moderation: string, now: string]
>((accountId, moderation, now) =>
  qb
    .insert(t.accountModeration)
    .values({ accountId: accountId, moderation: moderation, createdAt: now, updatedAt: now })
    .onConflictDoUpdate({
      target: t.accountModeration.accountId,
      set: { moderation: sql`${moderation}`, updatedAt: sql`${now}` },
    }),
);
