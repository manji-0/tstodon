import { and, asc, eq, sql } from "drizzle-orm";
import { qb } from "../builder";
import * as t from "../schema";

export const deleteAccountAlias = (accountId: string, id: string) =>
  qb
    .delete(t.accountAliases)
    .where(and(eq(t.accountAliases.accountId, accountId), eq(t.accountAliases.id, id)));

export const insertAccountAliasOrIgnore = (
  id: string,
  accountId: string,
  acct: string,
  actorUri: string,
  createdAt: string,
) => sql`INSERT OR IGNORE INTO ${t.accountAliases} (id, account_id, acct, actor_uri, created_at)
VALUES (${id}, ${accountId}, ${acct}, ${actorUri}, ${createdAt})`;

export const listAccountAliases = (accountId: string) =>
  qb
    .select({
      id: t.accountAliases.id,
      acct: t.accountAliases.acct,
      actor_uri: t.accountAliases.actorUri,
      created_at: t.accountAliases.createdAt,
    })
    .from(t.accountAliases)
    .where(eq(t.accountAliases.accountId, accountId))
    .orderBy(asc(t.accountAliases.id));
