import { eq, sql } from "drizzle-orm";
import { qb } from "./db/builder";
import * as t from "./db/schema";
import { d1PrepareTyped } from "./typed-sql";
import type { Result } from "neverthrow";
import { z } from "zod";
import { nowIso } from "./clock";
import { parseRows, runD1, type RepositoryError } from "./d1";
import { domainPolicyCopy, readDomainPolicy } from "./domain-policy-revision";
import { listAllowedDomains as listAllowedDomainsSql } from "./db/queries/domain-allows";
import { idCursorFragment, type IdCursor, newestFirst } from "./id-cursor";
import { newEntityId } from "./ids";

export type DomainAllowRow = Readonly<{
  id: string;
  domain: string;
  createdAt: string;
}>;

const SELECT = sql`id, domain, created_at`;

const DomainAllowDbRow = z.object({ id: z.string(), domain: z.string(), created_at: z.string() });

const IdRow = z.object({ id: z.string() });
const DomainRow = z.object({ domain: z.string() });

const toRow = (row: z.infer<typeof DomainAllowDbRow>): DomainAllowRow => ({
  id: row.id,
  domain: row.domain,
  createdAt: row.created_at,
});

export const listDomainAllows = async (
  db: D1Database,
  limit: number,
  cursor: IdCursor = {},
): Promise<Result<ReadonlyArray<DomainAllowRow>, RepositoryError>> =>
  runD1(async () => {
    const { where, order } = idCursorFragment(cursor);
    const { results } = await d1PrepareTyped(
      db,
      sql`SELECT ${SELECT} FROM domain_allows WHERE 1 = 1 ${where} ${order} LIMIT ${limit}`,
    ).all();
    return newestFirst(cursor, parseRows(DomainAllowDbRow, results).map(toRow));
  });

export const findDomainAllowById = async (
  db: D1Database,
  id: string,
): Promise<Result<DomainAllowRow | undefined, RepositoryError>> =>
  runD1(async () => {
    const { results } = await d1PrepareTyped(
      db,
      sql`SELECT ${SELECT} FROM domain_allows WHERE id = ${id} LIMIT 1`,
    ).all();
    const row = parseRows(DomainAllowDbRow, results)[0];
    return row ? toRow(row) : undefined;
  });

/**
 * Allow a domain, idempotently: an already allowed domain keeps its row and
 * `created_at`, so a repeated request answers the same document.
 */
export const insertDomainAllow = async (
  db: D1Database,
  domain: string,
): Promise<Result<DomainAllowRow, RepositoryError>> =>
  runD1(async () => {
    const { results } = await d1PrepareTyped(
      db,
      sql`INSERT INTO domain_allows (id, domain, created_at) VALUES (${newEntityId()}, ${domain}, ${nowIso()})
         ON CONFLICT(domain) DO UPDATE SET domain = excluded.domain
         RETURNING ${SELECT}`,
    ).all();
    const row = parseRows(DomainAllowDbRow, results)[0];
    if (!row) {
      throw new Error("domain allow insert returned no row");
    }
    return toRow(row);
  });

export const deleteDomainAllow = async (
  db: D1Database,
  id: string,
): Promise<Result<boolean, RepositoryError>> =>
  runD1(async () => {
    const { results } = await d1PrepareTyped(
      db,
      qb
        .delete(t.domainAllows)
        .where(eq(t.domainAllows.id, id))
        .returning({ id: t.domainAllows.id }),
    ).all();
    return parseRows(IdRow, results).length > 0;
  });

const allowedCopy = domainPolicyCopy<ReadonlySet<string>>();

/** Every allowed host, for the federation allow list. */
export const domainAllowHosts = async (
  db: D1Database,
): Promise<Result<ReadonlySet<string>, RepositoryError>> =>
  readDomainPolicy(
    db,
    allowedCopy,
    listAllowedDomainsSql(),
    (rows) => new Set(parseRows(DomainRow, rows).map((row) => row.domain)),
  );
