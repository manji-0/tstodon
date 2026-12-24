import { desc, eq, ne } from "drizzle-orm";
import { literal, qb } from "../builder";
import * as t from "../schema";

export const deleteDomainBlock = (id: string) =>
  qb.delete(t.domainBlocks).where(eq(t.domainBlocks.id, id)).returning({ id: t.domainBlocks.id });

export const findDomainBlockByDomain = (domain: string) =>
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
    .limit(1);

export const findDomainBlockById = (id: string) =>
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
    .limit(1);

export const insertDomainBlock = (
  id: string,
  domain: string,
  severity: string,
  rejectMedia: number,
  rejectReports: number,
  obfuscate: number,
  privateComment: string | null,
  publicComment: string | null,
  now: string,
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
  });

/**
 * Every instance domain rule, for the Worker's `DomainBlock.rule_for`: a host
 * follows the rule on its longest domain among itself and the domains above it.
 */
export const listDomainBlockRules = () =>
  qb
    .select({
      domain: t.domainBlocks.domain,
      severity: t.domainBlocks.severity,
      reject_media: t.domainBlocks.rejectMedia,
      reject_reports: t.domainBlocks.rejectReports,
    })
    .from(t.domainBlocks);

export const listPublicDomainBlocks = () =>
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
    .orderBy(desc(t.domainBlocks.id));

export const updateDomainBlock = (
  id: string,
  severity: string,
  rejectMedia: number,
  rejectReports: number,
  obfuscate: number,
  privateComment: string | null,
  publicComment: string | null,
  now: string,
) =>
  qb
    .update(t.domainBlocks)
    .set({
      severity: severity,
      rejectMedia: rejectMedia,
      rejectReports: rejectReports,
      obfuscate: obfuscate,
      privateComment: privateComment,
      publicComment: publicComment,
      updatedAt: now,
    })
    .where(eq(t.domainBlocks.id, id))
    .returning({ id: t.domainBlocks.id });
