import { eq, sql } from "drizzle-orm";
import { qb, statement } from "../builder";
import * as t from "../schema";

export const findWebSettings = statement<[accountId: string]>((accountId) =>
  qb
    .select({ data_json: t.webSettings.dataJson })
    .from(t.webSettings)
    .where(eq(t.webSettings.accountId, accountId)),
);

export const upsertWebSettings = statement<[accountId: string, dataJson: string, now: string]>(
  (accountId, dataJson, now) =>
    qb
      .insert(t.webSettings)
      .values({ accountId: accountId, dataJson: dataJson, updatedAt: now })
      .onConflictDoUpdate({
        target: t.webSettings.accountId,
        set: { dataJson: sql`excluded.data_json`, updatedAt: sql`excluded.updated_at` },
      }),
);
