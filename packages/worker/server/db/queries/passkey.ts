import { and, asc, eq, sql } from "drizzle-orm";
import { qb, statement } from "../builder";
import * as t from "../schema";

/**
 * One statement, so two concurrent removals cannot each see the other's
 * passkey and together leave the user with none.
 */
export const deleteAuthPasskeyKeepingOne = statement<[id: string, userId: string]>((id, userId) =>
  qb
    .delete(t.passkey)
    .where(
      and(
        eq(t.passkey.id, id),
        eq(t.passkey.userId, userId),
        sql`(SELECT COUNT(*) FROM passkey WHERE userId = ${userId}) > 1`,
      ),
    ),
);

export const listAuthPasskeys = statement<[userId: string]>((userId) =>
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
    .orderBy(asc(t.passkey.createdAt), asc(t.passkey.id)),
);

export const renameAuthPasskey = statement<[id: string, userId: string, name: string]>(
  (id, userId, name) =>
    qb
      .update(t.passkey)
      .set({ name: sql`${name}` })
      .where(and(eq(t.passkey.id, id), eq(t.passkey.userId, userId))),
);
