import { eq } from "drizzle-orm";
import { qb } from "../builder";
import * as t from "../schema";

export const deleteEmailDomainBlock = (id: string) =>
  qb
    .delete(t.emailDomainBlocks)
    .where(eq(t.emailDomainBlocks.id, id))
    .returning({ id: t.emailDomainBlocks.id });

export const findEmailDomainBlockByDomain = (domain: string) =>
  qb
    .select({
      id: t.emailDomainBlocks.id,
      domain: t.emailDomainBlocks.domain,
      created_at: t.emailDomainBlocks.createdAt,
    })
    .from(t.emailDomainBlocks)
    .where(eq(t.emailDomainBlocks.domain, domain))
    .limit(1);

export const findEmailDomainBlockById = (id: string) =>
  qb
    .select({
      id: t.emailDomainBlocks.id,
      domain: t.emailDomainBlocks.domain,
      created_at: t.emailDomainBlocks.createdAt,
    })
    .from(t.emailDomainBlocks)
    .where(eq(t.emailDomainBlocks.id, id))
    .limit(1);

export const insertEmailDomainBlock = (id: string, domain: string, createdAt: string) =>
  qb.insert(t.emailDomainBlocks).values({ id: id, domain: domain, createdAt: createdAt });
