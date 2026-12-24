import { and, asc, eq, sql } from "drizzle-orm";
import { qb } from "../builder";
import * as t from "../schema";

/**
 * One statement, so two concurrent removals cannot each see the other's
 * passkey and together leave the user with none.
 */
export const deleteAuthPasskeyKeepingOne = (id: string, userId: string) =>
  qb
    .delete(t.passkey)
    .where(
      and(
        eq(t.passkey.id, id),
        eq(t.passkey.userId, userId),
        sql`(SELECT COUNT(*) FROM passkey WHERE userId = ${userId}) > 1`,
      ),
    );

export const listAuthPasskeys = (userId: string) =>
  qb
    .select({
      id: t.passkey.id,
      name: t.passkey.name,
      createdAt: t.passkey.createdAt,
      deviceType: t.passkey.deviceType,
      backedUp: t.passkey.backedUp,
    })
    .from(t.passkey)
    .where(eq(t.passkey.userId, userId))
    .orderBy(asc(t.passkey.createdAt), asc(t.passkey.id));

export const renameAuthPasskey = (id: string, userId: string, name: string) =>
  qb
    .update(t.passkey)
    .set({ name: name })
    .where(and(eq(t.passkey.id, id), eq(t.passkey.userId, userId)));
