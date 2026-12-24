import { gte, sql } from "drizzle-orm";
import { qb, statement } from "../builder";
import * as t from "../schema";

export const countActiveAccountsSince = statement<[since_day: string]>((since_day) =>
  qb
    .select({ count: sql`COUNT(DISTINCT ${t.accountActivityDays.accountId})`.as("count") })
    .from(t.accountActivityDays)
    .where(gte(t.accountActivityDays.day, since_day)),
);

export const recordAccountActivityDay = statement<[accountId: string, day: string]>(
  (accountId, day) => sql`INSERT OR IGNORE INTO ${t.accountActivityDays} (account_id, day)
SELECT ${accountId}, ${day} WHERE EXISTS (SELECT 1 FROM ${t.accounts} WHERE id = ${accountId})`,
);
