import { and, asc, desc, eq, gt } from "drizzle-orm";
import { qb } from "../builder";
import * as t from "../schema";

export const deleteAuthSession = (sessionId: string) =>
  qb.delete(t.session).where(eq(t.session.id, sessionId));

export const deleteOwnAuthSession = (sessionId: string, userId: string) =>
  qb.delete(t.session).where(and(eq(t.session.id, sessionId), eq(t.session.userId, userId)));

export const listAuthSessions = (userId: string, now: number) =>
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
    .orderBy(desc(t.session.createdAt), asc(t.session.id));
