import { desc, sql } from "drizzle-orm";
import { inJsonList, qb } from "../builder";
import * as t from "../schema";

/**
 * The addresses of these accounts, most recently used first.
 */
export const listAccountIpsByAccountIdsJson = (accountIdsJson: string) =>
  qb
    .select({
      account_id: t.accountIps.accountId,
      ip: t.accountIps.ip,
      used_at: t.accountIps.usedAt,
    })
    .from(t.accountIps)
    .where(inJsonList(t.accountIps.accountId, accountIdsJson))
    .orderBy(desc(t.accountIps.usedAt));

/**
 * Every recorded (account, address) pair, for the admin `ip` filter's CIDR match.
 */
export const listAllAccountIps = () =>
  qb.select({ account_id: t.accountIps.accountId, ip: t.accountIps.ip }).from(t.accountIps);

export const recordAccountIp = (
  accountId: string,
  ip: string,
  usedAt: string,
) => sql`INSERT INTO ${t.accountIps} (account_id, ip, used_at)
SELECT ${accountId}, ${ip}, ${usedAt} WHERE EXISTS (SELECT 1 FROM ${t.accounts} WHERE id = ${accountId})
ON CONFLICT (account_id, ip) DO UPDATE SET used_at = excluded.used_at`;
