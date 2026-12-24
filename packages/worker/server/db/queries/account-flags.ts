import { and, eq, sql } from "drizzle-orm";
import { inJsonList, literal, qb, statement } from "../builder";
import * as t from "../schema";

export const listSensitizedAccountIds = statement<[idsJson: string]>((idsJson) =>
  qb
    .select({ account_id: t.accountFlags.accountId })
    .from(t.accountFlags)
    .where(
      and(eq(t.accountFlags.sensitized, literal(1)), inJsonList(t.accountFlags.accountId, idsJson)),
    ),
);

export const upsertAccountFlags = statement<
  [accountId: string, sensitized: number, pending: number, disabled: number, now: string]
>((accountId, sensitized, pending, disabled, now) =>
  qb
    .insert(t.accountFlags)
    .values({
      accountId: accountId,
      sensitized: sensitized,
      pending: pending,
      disabled: disabled,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: t.accountFlags.accountId,
      set: {
        sensitized: sql`${sensitized}`,
        pending: sql`${pending}`,
        disabled: sql`${disabled}`,
        updatedAt: sql`${now}`,
      },
    }),
);
