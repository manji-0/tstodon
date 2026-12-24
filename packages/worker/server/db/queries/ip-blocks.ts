import { asc, eq, sql } from "drizzle-orm";
import { qb, statement } from "../builder";
import * as t from "../schema";

export const deleteIpBlock = statement<[id: string]>((id) =>
  qb.delete(t.ipBlocks).where(eq(t.ipBlocks.id, id)),
);

export const findIpBlockById = statement<[id: string]>((id) =>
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
    .limit(1),
);

export const findIpBlockByIp = statement<[ip: string]>((ip) =>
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
    .limit(1),
);

export const insertIpBlock = statement<
  [id: string, ip: string, severity: string, comment: string, createdAt: string, expiresAt: string]
>((id, ip, severity, comment, createdAt, expiresAt) =>
  qb.insert(t.ipBlocks).values({
    id: id,
    ip: ip,
    severity: severity,
    comment: comment,
    createdAt: createdAt,
    updatedAt: createdAt,
    expiresAt: sql`NULLIF(${expiresAt}, '')`,
  }),
);

/**
 * Every IP block, for the per-isolate list the request middleware and sign-up check.
 */
export const listIpBlocks = statement<[]>(() =>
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
    .orderBy(asc(t.ipBlocks.id)),
);

export const updateIpBlock = statement<
  [id: string, ip: string, severity: string, comment: string, expiresAt: string, updatedAt: string]
>((id, ip, severity, comment, expiresAt, updatedAt) =>
  qb
    .update(t.ipBlocks)
    .set({
      ip: sql`${ip}`,
      severity: sql`${severity}`,
      comment: sql`${comment}`,
      expiresAt: sql`NULLIF(${expiresAt}, '')`,
      updatedAt: sql`${updatedAt}`,
    })
    .where(eq(t.ipBlocks.id, id)),
);
