import { and, asc, desc, eq, sql } from "drizzle-orm";
import { qb, statement } from "../builder";
import * as t from "../schema";

export const deleteAccountDomainBlock = statement<[accountId: string, domain: string]>(
  (accountId, domain) =>
    qb
      .delete(t.accountDomainBlocks)
      .where(
        and(
          eq(t.accountDomainBlocks.accountId, accountId),
          eq(t.accountDomainBlocks.domain, domain),
        ),
      )
      .returning({ domain: t.accountDomainBlocks.domain }),
);

export const findAccountDomainBlock = statement<[accountId: string, domain: string]>(
  (accountId, domain) =>
    qb
      .select({ domain: t.accountDomainBlocks.domain })
      .from(t.accountDomainBlocks)
      .where(
        and(
          eq(t.accountDomainBlocks.accountId, accountId),
          eq(t.accountDomainBlocks.domain, domain),
        ),
      )
      .limit(1),
);

/**
 * The account's block on either host of the actor: its account domain (`host`) or its URI's (`uri_host`), as an instance rule matches; none for an actor not cached.
 */
export const findActorDomainBlock = statement<[accountId: string, actorUri: string]>(
  (accountId, actorUri) => sql`SELECT domain FROM ${t.accountDomainBlocks}
WHERE account_id = ${accountId}
  AND domain IN (
    SELECT host FROM ${t.remoteActors} WHERE actor_uri = ${actorUri}
    UNION ALL
    SELECT uri_host FROM ${t.remoteActors} WHERE actor_uri = ${actorUri}
  )
LIMIT 1`,
);

export const insertAccountDomainBlock = statement<
  [accountId: string, domain: string, createdAt: string]
>((accountId, domain, createdAt) =>
  qb
    .insert(t.accountDomainBlocks)
    .values({ accountId: accountId, domain: domain, createdAt: createdAt })
    .onConflictDoNothing({
      target: [t.accountDomainBlocks.accountId, t.accountDomainBlocks.domain],
    }),
);

export const listAccountDomainBlocks = statement<[accountId: string]>((accountId) =>
  qb
    .select({ domain: t.accountDomainBlocks.domain })
    .from(t.accountDomainBlocks)
    .where(eq(t.accountDomainBlocks.accountId, accountId))
    .orderBy(desc(t.accountDomainBlocks.createdAt), asc(t.accountDomainBlocks.domain)),
);

export const pageAccountDomainBlocks = statement<
  [accountId: string, maxId: string, sinceId: string, limit: number]
>(
  (accountId, maxId, sinceId, limit) => sql`SELECT id, domain FROM ${t.accountDomainBlocks}
WHERE account_id = ${accountId}
  AND id > ${sinceId}
  -- X'FF' is a BLOB, which sorts after every TEXT id: no max_id, no upper bound.
  AND id < COALESCE(NULLIF(${maxId}, ''), X'FF')
ORDER BY id DESC
LIMIT ${limit}`,
);
