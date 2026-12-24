import { eq } from "drizzle-orm";
import { qb, statement } from "../builder";
import * as t from "../schema";

export const deleteCanonicalEmailBlock = statement<[id: string]>((id) =>
  qb
    .delete(t.canonicalEmailBlocks)
    .where(eq(t.canonicalEmailBlocks.id, id))
    .returning({ id: t.canonicalEmailBlocks.id }),
);

export const findCanonicalEmailBlockByHash = statement<[hash: string]>((hash) =>
  qb
    .select({
      id: t.canonicalEmailBlocks.id,
      canonical_email_hash: t.canonicalEmailBlocks.canonicalEmailHash,
      created_at: t.canonicalEmailBlocks.createdAt,
    })
    .from(t.canonicalEmailBlocks)
    .where(eq(t.canonicalEmailBlocks.canonicalEmailHash, hash))
    .limit(1),
);

export const findCanonicalEmailBlockById = statement<[id: string]>((id) =>
  qb
    .select({
      id: t.canonicalEmailBlocks.id,
      canonical_email_hash: t.canonicalEmailBlocks.canonicalEmailHash,
      created_at: t.canonicalEmailBlocks.createdAt,
    })
    .from(t.canonicalEmailBlocks)
    .where(eq(t.canonicalEmailBlocks.id, id))
    .limit(1),
);

export const insertCanonicalEmailBlock = statement<[id: string, hash: string, createdAt: string]>(
  (id, hash, createdAt) =>
    qb
      .insert(t.canonicalEmailBlocks)
      .values({ id: id, canonicalEmailHash: hash, createdAt: createdAt }),
);
