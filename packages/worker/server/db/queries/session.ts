import { and, asc, desc, eq, gt } from "drizzle-orm";
import { qb, statement } from "../builder";
import * as t from "../schema";

export const deleteAuthSession = statement<[sessionId: string]>((sessionId) =>
  qb.delete(t.session).where(eq(t.session.id, sessionId)),
);

export const deleteOwnAuthSession = statement<[sessionId: string, userId: string]>(
  (sessionId, userId) =>
    qb.delete(t.session).where(and(eq(t.session.id, sessionId), eq(t.session.userId, userId))),
);

export const listAuthSessions = statement<[userId: string, now: number]>((userId, now) =>
  qb
    .select({
      id: t.session.id,
      createdAt: t.session.createdAt,
      expiresAt: t.session.expiresAt,
      ipAddress: t.session.ipAddress,
      userAgent: t.session.userAgent,
    })
    .from(t.session)
    .where(and(eq(t.session.userId, userId), gt(t.session.expiresAt, now)))
    .orderBy(desc(t.session.createdAt), asc(t.session.id)),
);
