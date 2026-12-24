import { asc, eq, sql } from "drizzle-orm";
import { qb } from "../builder";
import * as t from "../schema";

export const deleteIpBlock = (id: string) => qb.delete(t.ipBlocks).where(eq(t.ipBlocks.id, id));

export const findIpBlockById = (id: string) =>
  qb
    .select({
      id: t.ipBlocks.id,
      ip: t.ipBlocks.ip,
      severity: t.ipBlocks.severity,
      comment: t.ipBlocks.comment,
      created_at: t.ipBlocks.createdAt,
      expires_at: t.ipBlocks.expiresAt,
    })
    .from(t.ipBlocks)
    .where(eq(t.ipBlocks.id, id))
    .limit(1);

export const findIpBlockByIp = (ip: string) =>
  qb
    .select({
      id: t.ipBlocks.id,
      ip: t.ipBlocks.ip,
      severity: t.ipBlocks.severity,
      comment: t.ipBlocks.comment,
      created_at: t.ipBlocks.createdAt,
      expires_at: t.ipBlocks.expiresAt,
    })
    .from(t.ipBlocks)
    .where(eq(t.ipBlocks.ip, ip))
    .limit(1);

export const insertIpBlock = (
  id: string,
  ip: string,
  severity: string,
  comment: string,
  createdAt: string,
  expiresAt: string,
) =>
  qb.insert(t.ipBlocks).values({
    id: id,
    ip: ip,
    severity: severity,
    comment: comment,
    createdAt: createdAt,
    updatedAt: createdAt,
    expiresAt: sql`NULLIF(${expiresAt}, '')`,
  });

/**
 * Every IP block, for the per-isolate list the request middleware and sign-up check.
 */
export const listIpBlocks = () =>
  qb
    .select({
      id: t.ipBlocks.id,
      ip: t.ipBlocks.ip,
      severity: t.ipBlocks.severity,
      comment: t.ipBlocks.comment,
      created_at: t.ipBlocks.createdAt,
      expires_at: t.ipBlocks.expiresAt,
    })
    .from(t.ipBlocks)
    .orderBy(asc(t.ipBlocks.id));

export const updateIpBlock = (
  id: string,
  ip: string,
  severity: string,
  comment: string,
  expiresAt: string,
  updatedAt: string,
) =>
  qb
    .update(t.ipBlocks)
    .set({
      ip: ip,
      severity: severity,
      comment: comment,
      expiresAt: sql`NULLIF(${expiresAt}, '')`,
      updatedAt: updatedAt,
    })
    .where(eq(t.ipBlocks.id, id));
