import { eq } from "drizzle-orm";
import { qb, statement } from "../builder";
import * as t from "../schema";

export const deleteEmailDomainBlock = statement<[id: string]>((id) =>
  qb
    .delete(t.emailDomainBlocks)
    .where(eq(t.emailDomainBlocks.id, id))
    .returning({ id: t.emailDomainBlocks.id }),
);

export const findEmailDomainBlockByDomain = statement<[domain: string]>((domain) =>
  qb
    .select({
      id: t.emailDomainBlocks.id,
      domain: t.emailDomainBlocks.domain,
      created_at: t.emailDomainBlocks.createdAt,
    })
    .from(t.emailDomainBlocks)
    .where(eq(t.emailDomainBlocks.domain, domain))
    .limit(1),
);

export const findEmailDomainBlockById = statement<[id: string]>((id) =>
  qb
    .select({
      id: t.emailDomainBlocks.id,
      domain: t.emailDomainBlocks.domain,
      created_at: t.emailDomainBlocks.createdAt,
    })
    .from(t.emailDomainBlocks)
    .where(eq(t.emailDomainBlocks.id, id))
    .limit(1),
);

export const insertEmailDomainBlock = statement<[id: string, domain: string, createdAt: string]>(
  (id, domain, createdAt) =>
    qb.insert(t.emailDomainBlocks).values({ id: id, domain: domain, createdAt: createdAt }),
);
