import { eq } from "drizzle-orm";
import { qb } from "../builder";
import * as t from "../schema";

export const deleteCanonicalEmailBlock = (id: string) =>
  qb
    .delete(t.canonicalEmailBlocks)
    .where(eq(t.canonicalEmailBlocks.id, id))
    .returning({ id: t.canonicalEmailBlocks.id });

export const findCanonicalEmailBlockByHash = (hash: string) =>
  qb
    .select({
      id: t.canonicalEmailBlocks.id,
      canonical_email_hash: t.canonicalEmailBlocks.canonicalEmailHash,
      created_at: t.canonicalEmailBlocks.createdAt,
    })
    .from(t.canonicalEmailBlocks)
    .where(eq(t.canonicalEmailBlocks.canonicalEmailHash, hash))
    .limit(1);

export const findCanonicalEmailBlockById = (id: string) =>
  qb
    .select({
      id: t.canonicalEmailBlocks.id,
      canonical_email_hash: t.canonicalEmailBlocks.canonicalEmailHash,
      created_at: t.canonicalEmailBlocks.createdAt,
    })
    .from(t.canonicalEmailBlocks)
    .where(eq(t.canonicalEmailBlocks.id, id))
    .limit(1);

export const insertCanonicalEmailBlock = (id: string, hash: string, createdAt: string) =>
  qb
    .insert(t.canonicalEmailBlocks)
    .values({ id: id, canonicalEmailHash: hash, createdAt: createdAt });
