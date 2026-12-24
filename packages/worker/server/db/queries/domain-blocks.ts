import { desc, eq, ne, sql } from "drizzle-orm";
import { literal, qb, statement } from "../builder";
import * as t from "../schema";

export const deleteDomainBlock = statement<[id: string]>((id) =>
  qb.delete(t.domainBlocks).where(eq(t.domainBlocks.id, id)).returning({ id: t.domainBlocks.id }),
);

export const findDomainBlockByDomain = statement<[domain: string]>((domain) =>
  qb
    .select({
      id: t.domainBlocks.id,
      domain: t.domainBlocks.domain,
      severity: t.domainBlocks.severity,
      reject_media: t.domainBlocks.rejectMedia,
      reject_reports: t.domainBlocks.rejectReports,
      obfuscate: t.domainBlocks.obfuscate,
      private_comment: t.domainBlocks.privateComment,
      public_comment: t.domainBlocks.publicComment,
      created_at: t.domainBlocks.createdAt,
    })
    .from(t.domainBlocks)
    .where(eq(t.domainBlocks.domain, domain))
    .limit(1),
);

export const findDomainBlockById = statement<[id: string]>((id) =>
  qb
    .select({
      id: t.domainBlocks.id,
      domain: t.domainBlocks.domain,
      severity: t.domainBlocks.severity,
      reject_media: t.domainBlocks.rejectMedia,
      reject_reports: t.domainBlocks.rejectReports,
      obfuscate: t.domainBlocks.obfuscate,
      private_comment: t.domainBlocks.privateComment,
      public_comment: t.domainBlocks.publicComment,
      created_at: t.domainBlocks.createdAt,
    })
    .from(t.domainBlocks)
    .where(eq(t.domainBlocks.id, id))
    .limit(1),
);

export const insertDomainBlock = statement<
  [
    id: string,
    domain: string,
    severity: string,
    rejectMedia: number,
    rejectReports: number,
    obfuscate: number,
    privateComment: string | null,
    publicComment: string | null,
    now: string,
  ]
>(
  (
    id,
    domain,
    severity,
    rejectMedia,
    rejectReports,
    obfuscate,
    privateComment,
    publicComment,
    now,
  ) =>
    qb.insert(t.domainBlocks).values({
      id: id,
      domain: domain,
      severity: severity,
      rejectMedia: rejectMedia,
      rejectReports: rejectReports,
      obfuscate: obfuscate,
      privateComment: privateComment,
      publicComment: publicComment,
      createdAt: now,
      updatedAt: now,
    }),
);

/**
 * Every instance domain rule, for the Worker's `DomainBlock.rule_for`: a host
 * follows the rule on its longest domain among itself and the domains above it.
 */
export const listDomainBlockRules = statement<[]>(() =>
  qb
    .select({
      domain: t.domainBlocks.domain,
      severity: t.domainBlocks.severity,
      reject_media: t.domainBlocks.rejectMedia,
      reject_reports: t.domainBlocks.rejectReports,
    })
    .from(t.domainBlocks),
);

export const listPublicDomainBlocks = statement<[]>(() =>
  qb
    .select({
      id: t.domainBlocks.id,
      domain: t.domainBlocks.domain,
      severity: t.domainBlocks.severity,
      reject_media: t.domainBlocks.rejectMedia,
      reject_reports: t.domainBlocks.rejectReports,
      obfuscate: t.domainBlocks.obfuscate,
      private_comment: t.domainBlocks.privateComment,
      public_comment: t.domainBlocks.publicComment,
      created_at: t.domainBlocks.createdAt,
    })
    .from(t.domainBlocks)
    .where(ne(t.domainBlocks.severity, literal("noop")))
    .orderBy(desc(t.domainBlocks.id)),
);

export const updateDomainBlock = statement<
  [
    id: string,
    severity: string,
    rejectMedia: number,
    rejectReports: number,
    obfuscate: number,
    privateComment: string | null,
    publicComment: string | null,
    now: string,
  ]
>((id, severity, rejectMedia, rejectReports, obfuscate, privateComment, publicComment, now) =>
  qb
    .update(t.domainBlocks)
    .set({
      severity: sql`${severity}`,
      rejectMedia: sql`${rejectMedia}`,
      rejectReports: sql`${rejectReports}`,
      obfuscate: sql`${obfuscate}`,
      privateComment: sql`${privateComment}`,
      publicComment: sql`${publicComment}`,
      updatedAt: sql`${now}`,
    })
    .where(eq(t.domainBlocks.id, id))
    .returning({ id: t.domainBlocks.id }),
);
