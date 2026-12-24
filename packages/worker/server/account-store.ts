import { asc, sql, type SQL } from "drizzle-orm";
import { qb } from "./db/builder";
import * as t from "./db/schema";
import { d1PrepareTyped } from "./typed-sql";
import {
  AccessEmail,
  AccountId,
  IsoInstant,
  type LocalAccount,
  Username,
  Visibility,
} from "@tstodon/domain";
import type { Statement } from "./db/builder";
import { schemaResult, Sensitive, type SensitiveValue, warmSchemas } from "@tstodon/core";
import { err, ok, type Result } from "neverthrow";
import { z } from "zod";
import { nowIso } from "./clock";
import { jsonStringArray, okValues, parseRows, type RepositoryError, runD1 } from "./d1";
import { queryTyped, runTyped, runTypedBatch } from "./typed-sql";
import { quotePolicyFromSql, quotePolicySql, visibilitySql } from "./sql-enums";
import {
  countAccounts as countAccountsSql,
  countSearchAccounts as countSearchAccountsSql,
  deleteAccount as deleteAccountSql,
  findAccountByAuthUserId as findAccountByAuthUserIdSql,
  findAccountByEmail as findAccountByEmailSql,
  findAccountById as findAccountByIdSql,
  findAccountByIdOrUsername as findAccountByIdOrUsernameSql,
  findAccountByUsername as findAccountByUsernameSql,
  findAccountsByIdsJson as findAccountsByIdsJsonSql,
  findAccountsByUsernamesJson as findAccountsByUsernamesJsonSql,
  insertAccount as insertAccountSql,
  listDirectoryAccountsByActive as listDirectoryAccountsByActiveSql,
  listDirectoryAccountsByNew as listDirectoryAccountsByNewSql,
  searchAccounts as searchAccountsSql,
  searchFollowedAccounts as searchFollowedAccountsSql,
  setAccountLocked as setAccountLockedSql,
  updateAccountProfile as updateAccountProfileSql,
} from "./db/queries/accounts";
import {
  findDeletedAccountName as findDeletedAccountNameSql,
  recordDeletedAccountName as recordDeletedAccountNameSql,
} from "./db/queries/deleted-account-names";
import { type AdminAccountFilters } from "./account-admin-store";

const CountRow = z.object({ count: z.union([z.number(), z.bigint()]) });
const IdRow = z.object({ id: z.string() });
const UsernameRow = z.object({ username: z.string() });

export const AccountRowSchema = z.object({
  id: z.string().min(1),
  username: z.string().min(1),
  access_email: Sensitive.schema(AccessEmail.schema),
  display_name: z.string(),
  locked: z.number(),
  default_post_visibility: z.string(),
  default_quote_policy: z.string(),
  public_key_pem: z.string().min(1),
  private_key_jwk: Sensitive.schema(z.string().min(1)),
  created_at: z.string().min(1),
  bio_text: z.string(),
});

export type AccountRow = z.infer<typeof AccountRowSchema>;

export const parseAccountRow = schemaResult(AccountRowSchema);

export const accountFromRow = (row: AccountRow): Result<LocalAccount, RepositoryError> => {
  const id = AccountId.parse(row.id);
  const username = Username.parse(row.username);
  const createdAt = IsoInstant.parse(row.created_at);
  const visibility = Visibility.selectableFromParam(row.default_post_visibility);
  if (id.isErr() || username.isErr() || createdAt.isErr() || visibility.isErr()) {
    return err({ kind: "RepositoryError", message: "invalid account row" });
  }
  return ok({
    kind: "LocalAccount",
    id: id.value,
    username: username.value,
    accessEmail: row.access_email,
    displayName: row.display_name,
    locked: row.locked === 1,
    defaultPostVisibility: visibility.value,
    defaultQuotePolicy: quotePolicyFromSql(row.default_quote_policy),
    publicKeyPem: row.public_key_pem,
    privateKeyJwk: row.private_key_jwk,
    createdAt: createdAt.value,
  });
};

export const findAccountById = async (
  db: D1Database,
  id: string,
): Promise<Result<LocalAccount | undefined, RepositoryError>> => {
  const queried = await runD1(async () => {
    return queryTyped(db, findAccountByIdSql(id), AccountRowSchema);
  });
  if (queried.isErr()) {
    return err(queried.error);
  }
  const row = queried.value[0];
  return row === undefined ? ok(undefined) : accountFromRow(row);
};

export const findAccountsByIds = async (
  db: D1Database,
  ids: ReadonlyArray<string>,
): Promise<Result<Map<string, LocalAccount>, RepositoryError>> => {
  const unique = [...new Set(ids.filter((id) => id.length > 0))];
  if (unique.length === 0) {
    return ok(new Map<string, LocalAccount>());
  }
  const queried = await runD1(async () =>
    queryTyped(db, findAccountsByIdsJsonSql(jsonStringArray(unique)), AccountRowSchema),
  );
  if (queried.isErr()) {
    return err(queried.error);
  }
  return ok(
    new Map(
      okValues(queried.value.map((row) => accountFromRow(row))).map((account) => [
        account.id,
        account,
      ]),
    ),
  );
};

export const findAccountByUsername = async (
  db: D1Database,
  username: string,
): Promise<Result<LocalAccount | undefined, RepositoryError>> => {
  const queried = await runD1(async () => {
    return queryTyped(db, findAccountByUsernameSql(username.toLowerCase()), AccountRowSchema);
  });
  if (queried.isErr()) {
    return err(queried.error);
  }
  const row = queried.value[0];
  return row === undefined ? ok(undefined) : accountFromRow(row);
};

/** Resolve many local usernames in one (or few chunked) IN queries. */
export const findAccountsByUsernames = async (
  db: D1Database,
  usernames: ReadonlyArray<string>,
): Promise<Result<LocalAccount[], RepositoryError>> => {
  const normalized = [
    ...new Set(
      usernames
        .map((username) => username.trim().toLowerCase())
        .filter((username) => username.length > 0),
    ),
  ];
  if (normalized.length === 0) {
    return ok([]);
  }
  const queried = await runD1(async () =>
    queryTyped(db, findAccountsByUsernamesJsonSql(jsonStringArray(normalized)), AccountRowSchema),
  );
  if (queried.isErr()) {
    return err(queried.error);
  }
  return ok(okValues(queried.value.map((row) => accountFromRow(row))));
};

export const findAccountByEmail = async (
  db: D1Database,
  email: SensitiveValue<AccessEmail>,
): Promise<Result<LocalAccount | undefined, RepositoryError>> => {
  const queried = await runD1(async () => {
    return queryTyped(db, findAccountByEmailSql(email.reveal()), AccountRowSchema);
  });
  if (queried.isErr()) {
    return err(queried.error);
  }
  const row = queried.value[0];
  return row === undefined ? ok(undefined) : accountFromRow(row);
};

/** The local account the Better Auth user `authUserId` signs in as. */
export const findAccountByAuthUserId = async (
  db: D1Database,
  authUserId: string,
): Promise<Result<LocalAccount | undefined, RepositoryError>> => {
  const queried = await runD1(async () =>
    queryTyped(db, findAccountByAuthUserIdSql(authUserId), AccountRowSchema),
  );
  if (queried.isErr()) {
    return err(queried.error);
  }
  const row = queried.value[0];
  return row === undefined ? ok(undefined) : accountFromRow(row);
};

/** Whose accounts a local account search lists: anyone's, or those one account follows. */
export type LocalAccountSearchScope =
  | Readonly<{ kind: "Everyone" }>
  | Readonly<{ kind: "FollowedBy"; accountId: string }>;

/**
 * Local accounts whose username or display name contains `query`, by
 * username, leaving out those search may not list (pending approval or
 * suspended), so `offset` counts listed accounts. The match is
 * `containsFolded` (`server/d1.ts`): no pattern, so no length limit.
 */
export const searchAccounts = async (
  db: D1Database,
  query: string,
  scope: LocalAccountSearchScope,
  limit: number,
  offset: number,
): Promise<Result<LocalAccount[], RepositoryError>> =>
  runD1(async () => {
    const results = await queryTyped(
      db,
      scope.kind === "Everyone"
        ? searchAccountsSql(query, limit, offset)
        : searchFollowedAccountsSql(query, scope.accountId, limit, offset),
      AccountRowSchema,
    );
    return results.flatMap((row) => {
      const parsed = accountFromRow(row);
      return parsed.isOk() ? [parsed.value] : [];
    });
  });

/** How many accounts {@link searchAccounts} lists for `query` to everyone. */
export const countSearchAccounts = async (
  db: D1Database,
  query: string,
): Promise<Result<number, RepositoryError>> =>
  runD1(async () => {
    const rows = await queryTyped(db, countSearchAccountsSql(query), CountRow);
    return Number(rows[0]?.count ?? 0);
  });

/** What an insert binds, in `insertAccount`'s column order. */
const insertValues = (account: LocalAccount) =>
  [
    account.id,
    account.username,
    account.accessEmail.reveal(),
    account.displayName,
    account.locked ? 1 : 0,
    visibilitySql(account.defaultPostVisibility),
    quotePolicySql(account.defaultQuotePolicy),
    account.publicKeyPem,
    account.privateKeyJwk.reveal(),
    account.createdAt,
    account.createdAt,
    "",
  ] as const;

export const insertAccount = async (
  db: D1Database,
  account: LocalAccount,
): Promise<Result<void, RepositoryError>> =>
  runD1(async () => {
    await runTyped(db, insertAccountSql(...insertValues(account)));
  });

/**
 * Insert `account` only while no local account exists: single-user mode's
 * owner. The check is part of the insert, so of two first sign-ins only one
 * gets a row. False when another account was already there.
 */
export const insertFirstAccount = async (
  db: D1Database,
  account: LocalAccount,
): Promise<Result<boolean, RepositoryError>> =>
  runD1(async () => {
    const values = insertValues(account).map((value) => sql`${value}`);
    const result = await d1PrepareTyped(
      db,
      sql`INSERT INTO accounts (
           id, username, access_email, display_name, locked,
           default_post_visibility, default_quote_policy,
           public_key_pem, private_key_jwk, created_at, updated_at, bio_text
         )
         SELECT ${sql.join(values, sql`, `)}
         WHERE NOT EXISTS (SELECT 1 FROM accounts)`,
    ).run();
    return result.meta.changes === 1;
  });

export const countAccounts = async (db: D1Database): Promise<Result<number, RepositoryError>> =>
  runD1(async () => {
    const rows = await queryTyped(db, countAccountsSql(), CountRow);
    return Number(rows[0]?.count ?? 0);
  });

/**
 * Single-user mode's owner: the first local account not suspended, as
 * Mastodon's `Account.local.without_suspended.without_internal.first`.
 */
export const findOwnerAccountId = async (
  db: D1Database,
): Promise<Result<string | undefined, RepositoryError>> =>
  runD1(async () => {
    const result = await d1PrepareTyped(
      db,
      qb
        .select({ id: t.accounts.id })
        .from(t.accounts)
        .where(sql`NOT EXISTS (
           SELECT 1 FROM account_moderation m
           WHERE m.account_id = ${t.accounts.id} AND m.moderation = 'Suspended'
         )`)
        .orderBy(asc(t.accounts.createdAt), asc(t.accounts.id))
        .limit(1),
    ).all();
    return parseRows(IdRow, result.results)[0]?.id;
  });

export const listDirectoryAccounts = async (
  db: D1Database,
  input: Readonly<{ order: "new" | "active"; limit: number; offset: number }>,
): Promise<Result<LocalAccount[], RepositoryError>> =>
  runD1(async () => {
    const results =
      input.order === "active"
        ? await queryTyped(
            db,
            listDirectoryAccountsByActiveSql(input.limit, input.offset),
            AccountRowSchema,
          )
        : await queryTyped(
            db,
            listDirectoryAccountsByNewSql(input.limit, input.offset),
            AccountRowSchema,
          );
    return okValues(results.map((row) => accountFromRow(row)));
  });

/** Toggle whether the account approves followers by hand. */
export const setAccountLocked = async (
  db: D1Database,
  accountId: string,
  locked: boolean,
): Promise<Result<void, RepositoryError>> => {
  const written = await runD1(async () => {
    await runTyped(db, setAccountLockedSql(locked ? 1 : 0, accountId));
  });
  return written.map(() => undefined);
};

/**
 * Purge a local account; every dependent row cascades from it. Its username
 * is kept in `deleted_account_names`, in the same batch, so its actor URI
 * answers 410 from then on ({@link isDeletedAccountName}). `alongside` runs
 * in the same batch, so it commits if and only if the deletion does: the
 * account's last activity, which must not outlive a failed deletion nor be
 * lost after one that committed.
 */
export const deleteAccount = async (
  db: D1Database,
  id: string,
  alongside: ReadonlyArray<Statement> = [],
): Promise<Result<boolean, RepositoryError>> =>
  (
    await runTypedBatch(db, [
      ...alongside,
      recordDeletedAccountNameSql(id, nowIso()),
      deleteAccountSql(id),
    ])
  ).map((results) => parseRows(IdRow, results.at(-1)?.results).length > 0);

/** Whether `username` was a local account that has been deleted. */
export const isDeletedAccountName = async (
  db: D1Database,
  username: string,
): Promise<Result<boolean, RepositoryError>> =>
  runD1(
    async () => (await queryTyped(db, findDeletedAccountNameSql(username), UsernameRow)).length > 0,
  );

export const STATUS_SQL: Readonly<Record<AdminAccountFilters["status"], SQL>> = {
  all: sql`1`,
  active: sql`id NOT IN (SELECT account_id FROM account_moderation WHERE moderation = 'Suspended')`,
  pending: sql`id IN (SELECT account_id FROM account_flags WHERE pending <> 0)`,
  disabled: sql`id IN (SELECT account_id FROM account_flags WHERE disabled <> 0)`,
  silenced: sql`id IN (SELECT account_id FROM account_moderation WHERE moderation = 'Silenced')`,
  suspended: sql`id IN (SELECT account_id FROM account_moderation WHERE moderation = 'Suspended')`,
  sensitized: sql`id IN (SELECT account_id FROM account_flags WHERE sensitized <> 0)`,
};

export const findAccountByIdOrUsername = async (
  db: D1Database,
  idOrUsername: string,
): Promise<Result<LocalAccount | undefined, RepositoryError>> => {
  const queried = await runD1(async () =>
    queryTyped(
      db,
      findAccountByIdOrUsernameSql(idOrUsername, idOrUsername.toLowerCase()),
      AccountRowSchema,
    ),
  );
  if (queried.isErr()) {
    return err(queried.error);
  }
  const row = queried.value[0];
  return row === undefined ? ok(undefined) : accountFromRow(row);
};

export const updateAccountProfile = async (
  db: D1Database,
  accountId: string,
  displayName: string,
): Promise<Result<void, RepositoryError>> =>
  runD1(async () => {
    await runTyped(db, updateAccountProfileSql(displayName, nowIso(), accountId));
  });

// Module-init compile so Workers startup `new Function` installs fast paths before requests.
warmSchemas([AccountRowSchema]);
