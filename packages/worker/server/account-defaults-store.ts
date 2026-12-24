import { eq, sql, type SQL } from "drizzle-orm";
import { qb } from "./db/builder";
import * as t from "./db/schema";
import { d1PrepareTyped } from "./typed-sql";
import { type QuoteApprovalPolicy, type Visibility } from "@tstodon/domain";
import type { Result } from "neverthrow";
import { z } from "zod";
import { nowIso } from "./clock";
import { parseRows, type RepositoryError, runD1 } from "./d1";
import { quotePolicySql, visibilitySql } from "./sql-enums";

const ComposeDefaultsRow = z.object({
  default_language: z.string().nullable(),
  default_sensitive: z.number(),
});

/** The posting defaults a new status inherits when it omits them. */
export type ComposeDefaults = Readonly<{
  language: string | null;
  sensitive: boolean;
}>;

export const findComposeDefaults = async (
  db: D1Database,
  accountId: string,
): Promise<Result<ComposeDefaults, RepositoryError>> =>
  runD1(async () => {
    const found = await d1PrepareTyped(
      db,
      qb
        .select({
          default_language: t.accounts.defaultLanguage,
          default_sensitive: t.accounts.defaultSensitive,
        })
        .from(t.accounts)
        .where(eq(t.accounts.id, accountId))
        .limit(1),
    ).first();
    const row = parseRows(ComposeDefaultsRow, [found])[0];
    return {
      language:
        row?.default_language !== null &&
        row?.default_language !== undefined &&
        row.default_language.length > 0
          ? row.default_language
          : null,
      sensitive: (row?.default_sensitive ?? 0) !== 0,
    };
  });

/** Store the account-level defaults Mastodon exposes as `source`. */
export const updateAccountDefaults = async (
  db: D1Database,
  accountId: string,
  input: Readonly<{
    visibility?: Visibility;
    quotePolicy?: QuoteApprovalPolicy;
    language?: string | null;
    sensitive?: boolean;
  }>,
): Promise<Result<void, RepositoryError>> =>
  runD1(async () => {
    const assignments: SQL[] = [];
    if (input.visibility) {
      assignments.push(sql`default_post_visibility = ${visibilitySql(input.visibility)}`);
    }
    if (input.quotePolicy) {
      assignments.push(sql`default_quote_policy = ${quotePolicySql(input.quotePolicy)}`);
    }
    if (input.language !== undefined) {
      assignments.push(sql`default_language = ${input.language}`);
    }
    if (input.sensitive !== undefined) {
      assignments.push(sql`default_sensitive = ${input.sensitive ? "1" : "0"}`);
    }
    if (assignments.length === 0) {
      return;
    }
    await d1PrepareTyped(
      db,
      sql`UPDATE accounts SET ${sql.join(assignments, sql`, `)}, updated_at = ${nowIso()} WHERE id = ${accountId}`,
    ).run();
  });
