import { gte, sql } from "drizzle-orm";
import { qb } from "../builder";
import * as t from "../schema";

export const countActiveAccountsSince = (since_day: string) =>
  qb
    .select({ count: sql`COUNT(DISTINCT ${t.accountActivityDays.accountId})`.as("count") })
    .from(t.accountActivityDays)
    .where(gte(t.accountActivityDays.day, since_day));

export const recordAccountActivityDay = (
  accountId: string,
  day: string,
) => sql`INSERT OR IGNORE INTO ${t.accountActivityDays} (account_id, day)
SELECT ${accountId}, ${day} WHERE EXISTS (SELECT 1 FROM ${t.accounts} WHERE id = ${accountId})`;
