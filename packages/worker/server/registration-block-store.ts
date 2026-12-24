import { sql } from "drizzle-orm";
import { inJsonList, qb } from "./db/builder";
import * as t from "./db/schema";
import { d1PrepareTyped } from "./typed-sql";
import type { SensitiveValue } from "@tstodon/core";
import { Hostname } from "@tstodon/domain";
import { z } from "zod";
import { ok, type Result } from "neverthrow";
import { nowIso } from "./clock";
import { parseRows, runD1, type RepositoryError } from "./d1";
import { idCursorFragment, type IdCursor, newestFirst } from "./id-cursor";
import { newEntityId } from "./ids";
import { queryTyped, runTyped } from "./typed-sql";
import { emailDomainAccountHistory as emailDomainAccountHistorySql } from "./db/queries/accounts";
import {
  deleteCanonicalEmailBlock as deleteCanonicalEmailBlockSql,
  findCanonicalEmailBlockById as findCanonicalEmailBlockByIdSql,
  findCanonicalEmailBlockByHash as findCanonicalEmailBlockByHashSql,
  insertCanonicalEmailBlock as insertCanonicalEmailBlockSql,
} from "./db/queries/canonical-email-blocks";
import {
  deleteEmailDomainBlock as deleteEmailDomainBlockSql,
  findEmailDomainBlockById as findEmailDomainBlockByIdSql,
  insertEmailDomainBlock as insertEmailDomainBlockSql,
} from "./db/queries/email-domain-blocks";

const IdCanonicalEmailHashCreatedAtRow = z.object({
  id: z.string(),
  canonical_email_hash: z.string(),
  created_at: z.string(),
});
const IdRow = z.object({ id: z.string() });
const IdDomainCreatedAtRow = z.object({
  id: z.string(),
  domain: z.string(),
  created_at: z.string(),
});
const DayAccountsRow = z.object({ day: z.string(), accounts: z.number() });

export type CanonicalEmailBlock = Readonly<{
  id: string;
  canonicalEmailHash: string;
  createdAt: string;
}>;

export type EmailDomainBlock = Readonly<{
  id: string;
  domain: string;
  createdAt: string;
}>;

/**
 * Mastodon's canonical form: lowercase, the local part loses its dots and any
 * `+tag`, then the address is SHA-256 hashed. Two spellings of one mailbox
 * therefore block each other.
 */
export const canonicalEmailHash = async (email: SensitiveValue<string>): Promise<string> => {
  const [local = "", domain = ""] = email.reveal().trim().toLowerCase().split("@", 2);
  const canonicalLocal = (local.split("+", 1)[0] ?? "").replaceAll(".", "");
  const bytes = new TextEncoder().encode(`${canonicalLocal}@${domain}`);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
};

const CanonicalEmailBlockRowSchema = z.object({
  id: z.string(),
  canonical_email_hash: z.string(),
  created_at: z.string(),
});

const canonicalFromRow = (
  row: z.infer<typeof CanonicalEmailBlockRowSchema>,
): CanonicalEmailBlock => ({
  id: row.id,
  canonicalEmailHash: row.canonical_email_hash,
  createdAt: row.created_at,
});

const EmailDomainBlockRowSchema = z.object({
  id: z.string(),
  domain: z.string(),
  created_at: z.string(),
});

const domainFromRow = (row: z.infer<typeof EmailDomainBlockRowSchema>): EmailDomainBlock => ({
  id: row.id,
  domain: row.domain,
  createdAt: row.created_at,
});

export const listCanonicalEmailBlocks = async (
  db: D1Database,
  limit: number,
  cursor: IdCursor = {},
): Promise<Result<ReadonlyArray<CanonicalEmailBlock>, RepositoryError>> =>
  runD1(async () => {
    const { where, order } = idCursorFragment(cursor);
    const { results } = await d1PrepareTyped(
      db,
      sql`SELECT id, canonical_email_hash, created_at FROM canonical_email_blocks
         WHERE 1 = 1 ${where} ${order} LIMIT ${limit}`,
    ).all();
    return newestFirst(
      cursor,
      parseRows(CanonicalEmailBlockRowSchema, results).map(canonicalFromRow),
    );
  });

export const findCanonicalEmailBlockById = async (
  db: D1Database,
  id: string,
): Promise<Result<CanonicalEmailBlock | undefined, RepositoryError>> =>
  runD1(async () => {
    const rows = await queryTyped(
      db,
      findCanonicalEmailBlockByIdSql(id),
      IdCanonicalEmailHashCreatedAtRow,
    );
    const row = rows[0];
    return row ? canonicalFromRow(row) : undefined;
  });

export const findCanonicalEmailBlockByEmail = async (
  db: D1Database,
  email: SensitiveValue<string>,
): Promise<Result<CanonicalEmailBlock | undefined, RepositoryError>> => {
  const hash = await canonicalEmailHash(email);
  const queried = await runD1(async () =>
    queryTyped(db, findCanonicalEmailBlockByHashSql(hash), IdCanonicalEmailHashCreatedAtRow),
  );
  if (queried.isErr()) {
    return queried.map(() => undefined);
  }
  const row = queried.value[0];
  return ok(row ? canonicalFromRow(row) : undefined);
};

/** Block a canonical email hash; a duplicate hash is refused by the unique index. */
export const insertCanonicalEmailBlock = async (
  db: D1Database,
  hash: string,
): Promise<Result<CanonicalEmailBlock, RepositoryError>> =>
  runD1(async () => {
    const id = newEntityId();
    const createdAt = nowIso();
    await runTyped(db, insertCanonicalEmailBlockSql(id, hash, createdAt));
    return { id, canonicalEmailHash: hash, createdAt };
  });

export const deleteCanonicalEmailBlock = async (
  db: D1Database,
  id: string,
): Promise<Result<boolean, RepositoryError>> =>
  runD1(async () => {
    const rows = await queryTyped(db, deleteCanonicalEmailBlockSql(id), IdRow);
    return rows.length > 0;
  });

export const listEmailDomainBlocks = async (
  db: D1Database,
  limit: number,
  cursor: IdCursor = {},
): Promise<Result<ReadonlyArray<EmailDomainBlock>, RepositoryError>> =>
  runD1(async () => {
    const { where, order } = idCursorFragment(cursor);
    const { results } = await d1PrepareTyped(
      db,
      sql`SELECT id, domain, created_at FROM email_domain_blocks
         WHERE 1 = 1 ${where} ${order} LIMIT ${limit}`,
    ).all();
    return newestFirst(cursor, parseRows(EmailDomainBlockRowSchema, results).map(domainFromRow));
  });

export const findEmailDomainBlockById = async (
  db: D1Database,
  id: string,
): Promise<Result<EmailDomainBlock | undefined, RepositoryError>> =>
  runD1(async () => {
    const rows = await queryTyped(db, findEmailDomainBlockByIdSql(id), IdDomainCreatedAtRow);
    const row = rows[0];
    return row ? domainFromRow(row) : undefined;
  });

export const insertEmailDomainBlock = async (
  db: D1Database,
  domain: string,
): Promise<Result<EmailDomainBlock, RepositoryError>> =>
  runD1(async () => {
    const id = newEntityId();
    const createdAt = nowIso();
    await runTyped(db, insertEmailDomainBlockSql(id, domain, createdAt));
    return { id, domain, createdAt };
  });

export const deleteEmailDomainBlock = async (
  db: D1Database,
  id: string,
): Promise<Result<boolean, RepositoryError>> =>
  runD1(async () => {
    const rows = await queryTyped(db, deleteEmailDomainBlockSql(id), IdRow);
    return rows.length > 0;
  });

/**
 * True when this address may not create a new account: its domain is blocked,
 * or its canonical hash was blocked after a moderation action.
 */
export const isRegistrationBlocked = async (
  db: D1Database,
  email: SensitiveValue<string>,
): Promise<Result<boolean, RepositoryError>> => {
  const [local, rawDomain] = email.reveal().trim().split("@", 2);
  const domain = rawDomain === undefined ? undefined : Hostname.fromInput(rawDomain);
  if (!local || domain === undefined) {
    return ok(false);
  }
  // `EmailDomainBlock::Matcher#domains_with_variants`: the address's host and
  // each domain above it, in the ASCII form blocks are stored in.
  const blockedDomain = await runD1(async () => {
    const { results } = await d1PrepareTyped(
      db,
      qb
        .select({ id: t.emailDomainBlocks.id })
        .from(t.emailDomainBlocks)
        .where(inJsonList(t.emailDomainBlocks.domain, JSON.stringify(Hostname.variants(domain))))
        .limit(1),
    ).all();
    return parseRows(IdRow, results);
  });
  if (blockedDomain.isErr()) {
    return blockedDomain.map(() => false);
  }
  if (blockedDomain.value.length > 0) {
    return ok(true);
  }
  const canonical = await findCanonicalEmailBlockByEmail(db, email);
  if (canonical.isErr()) {
    return canonical.map(() => false);
  }
  return ok(canonical.value !== undefined);
};

/** Accounts created per day for a blocked domain, newest first (Mastodon: 5 days). */
export const emailDomainHistory = async (
  db: D1Database,
  domain: string,
  days: number = 5,
): Promise<
  Result<ReadonlyArray<{ day: string; accounts: string; uses: string }>, RepositoryError>
> =>
  runD1(async () => {
    const startOfToday = new Date();
    startOfToday.setUTCHours(0, 0, 0, 0);
    const since = new Date(startOfToday.getTime() - (days - 1) * 24 * 60 * 60 * 1000);
    const rows = await queryTyped(
      db,
      emailDomainAccountHistorySql(domain, since.toISOString()),
      DayAccountsRow,
    );
    const counts = new Map(rows.map((row) => [row.day, Number(row.accounts)]));
    return Array.from({ length: Math.max(0, Math.ceil(days)) }, (_, index) => {
      const day = new Date(since.getTime() + index * 24 * 60 * 60 * 1000);
      return {
        day: String(Math.floor(day.getTime() / 1000)),
        accounts: String(counts.get(day.toISOString().slice(0, 10)) ?? 0),
        uses: "0",
      };
    }).toReversed();
  });
