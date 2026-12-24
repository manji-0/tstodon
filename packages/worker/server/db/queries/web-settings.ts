import { eq, sql } from "drizzle-orm";
import { qb } from "../builder";
import * as t from "../schema";

export const findWebSettings = (accountId: string) =>
  qb
    .select({ data_json: t.webSettings.dataJson })
    .from(t.webSettings)
    .where(eq(t.webSettings.accountId, accountId));

export const upsertWebSettings = (accountId: string, dataJson: string, now: string) =>
  qb
    .insert(t.webSettings)
    .values({ accountId: accountId, dataJson: dataJson, updatedAt: now })
    .onConflictDoUpdate({
      target: t.webSettings.accountId,
      set: { dataJson: sql`excluded.data_json`, updatedAt: sql`excluded.updated_at` },
    });
