import { and, asc, eq, sql } from "drizzle-orm";
import { qb, statement } from "../builder";
import * as t from "../schema";

export const deleteAccountAlias = statement<[accountId: string, id: string]>((accountId, id) =>
  qb
    .delete(t.accountAliases)
    .where(and(eq(t.accountAliases.accountId, accountId), eq(t.accountAliases.id, id))),
);

export const insertAccountAliasOrIgnore = statement<
  [id: string, accountId: string, acct: string, actorUri: string, createdAt: string]
>(
  (
    id,
    accountId,
    acct,
    actorUri,
    createdAt,
  ) => sql`INSERT OR IGNORE INTO ${t.accountAliases} (id, account_id, acct, actor_uri, created_at)
VALUES (${id}, ${accountId}, ${acct}, ${actorUri}, ${createdAt})`,
);

export const listAccountAliases = statement<[accountId: string]>((accountId) =>
  qb
    .select({
      id: t.accountAliases.id,
      acct: t.accountAliases.acct,
      actor_uri: t.accountAliases.actorUri,
      created_at: t.accountAliases.createdAt,
    })
    .from(t.accountAliases)
    .where(eq(t.accountAliases.accountId, accountId))
    .orderBy(asc(t.accountAliases.id)),
);
