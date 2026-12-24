import { eq, sql } from "drizzle-orm";
import { qb, statement } from "../builder";
import * as t from "../schema";

export const findDeletedAccountName = statement<[username: string]>((username) =>
  qb
    .select({ username: t.deletedAccountNames.username })
    .from(t.deletedAccountNames)
    .where(eq(t.deletedAccountNames.username, username)),
);

/**
 * Keep the username of an account that is about to be deleted.
 */
export const recordDeletedAccountName = statement<[accountId: string, deletedAt: string]>(
  (
    accountId,
    deletedAt,
  ) => sql`INSERT OR REPLACE INTO ${t.deletedAccountNames} (username, deleted_at)
SELECT username, ${deletedAt} FROM ${t.accounts} WHERE id = ${accountId}`,
);
