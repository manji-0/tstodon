import { and, eq } from "drizzle-orm";
import { inJsonList, literal, qb } from "../builder";
import * as t from "../schema";

export const listSensitizedAccountIds = (idsJson: string) =>
  qb
    .select({ account_id: t.accountFlags.accountId })
    .from(t.accountFlags)
    .where(
      and(eq(t.accountFlags.sensitized, literal(1)), inJsonList(t.accountFlags.accountId, idsJson)),
    );

export const upsertAccountFlags = (
  accountId: string,
  sensitized: number,
  pending: number,
  disabled: number,
  now: string,
) =>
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
      set: { sensitized: sensitized, pending: pending, disabled: disabled, updatedAt: now },
    });
