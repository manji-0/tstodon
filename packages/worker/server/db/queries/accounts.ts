import { and, asc, desc, eq, gt, gte, isNull, lt, or, sql } from "drizzle-orm";
import { inJsonList, qb, statement } from "../builder";
import * as t from "../schema";

export const countAccounts = statement<[]>(() =>
  qb.select({ count: sql`COUNT(*)`.as("count") }).from(t.accounts),
);

/**
 * The number of rows searchAccounts lists.
 */
export const countSearchAccounts = statement<[term: string]>((term) =>
  qb
    .select({ count: sql`COUNT(*)`.as("count") })
    .from(t.accounts)
    .where(
      and(
        or(
          sql`instr(lower(${t.accounts.username}), lower(${term})) > 0`,
          sql`instr(lower(${t.accounts.displayName}), lower(${term})) > 0`,
        ),
        sql`${t.accounts.id} NOT IN (SELECT account_id FROM account_flags WHERE pending <> 0)`,
        sql`${t.accounts.id} NOT IN (SELECT account_id FROM account_moderation WHERE moderation = 'Suspended')`,
      ),
    ),
);

export const deleteAccount = statement<[id: string]>((id) =>
  qb.delete(t.accounts).where(eq(t.accounts.id, id)).returning({ id: t.accounts.id }),
);

export const emailDomainAccountHistory = statement<[domain: string, since: string]>(
  (domain, since) =>
    qb
      .select({
        day: sql`substr(${t.accounts.createdAt}, 1, 10)`.as("day"),
        accounts: sql`COUNT(*)`.as("accounts"),
      })
      .from(t.accounts)
      .where(
        and(
          sql`substr(${t.accounts.accessEmail}, instr(${t.accounts.accessEmail}, '@') + 1) = ${domain}`,
          gte(t.accounts.createdAt, since),
        ),
      )
      .groupBy(sql`day`),
);

export const findAccountByAuthUserId = statement<[authUserId: string]>((authUserId) =>
  qb
    .select({
      id: t.accounts.id,
      username: t.accounts.username,
      access_email: t.accounts.accessEmail,
      display_name: t.accounts.displayName,
      locked: t.accounts.locked,
      default_post_visibility: t.accounts.defaultPostVisibility,
      default_quote_policy: t.accounts.defaultQuotePolicy,
      public_key_pem: t.accounts.publicKeyPem,
      private_key_jwk: t.accounts.privateKeyJwk,
      created_at: t.accounts.createdAt,
      bio_text: sql`COALESCE(${t.accounts.bioText}, '')`.as("bio_text"),
    })
    .from(t.accounts)
    .where(eq(t.accounts.authUserId, authUserId)),
);

export const findAccountByEmail = statement<[email: string]>((email) =>
  qb
    .select({
      id: t.accounts.id,
      username: t.accounts.username,
      access_email: t.accounts.accessEmail,
      display_name: t.accounts.displayName,
      locked: t.accounts.locked,
      default_post_visibility: t.accounts.defaultPostVisibility,
      default_quote_policy: t.accounts.defaultQuotePolicy,
      public_key_pem: t.accounts.publicKeyPem,
      private_key_jwk: t.accounts.privateKeyJwk,
      created_at: t.accounts.createdAt,
      bio_text: sql`COALESCE(${t.accounts.bioText}, '')`.as("bio_text"),
    })
    .from(t.accounts)
    .where(eq(t.accounts.accessEmail, email)),
);

export const findAccountById = statement<[id: string]>((id) =>
  qb
    .select({
      id: t.accounts.id,
      username: t.accounts.username,
      access_email: t.accounts.accessEmail,
      display_name: t.accounts.displayName,
      locked: t.accounts.locked,
      default_post_visibility: t.accounts.defaultPostVisibility,
      default_quote_policy: t.accounts.defaultQuotePolicy,
      public_key_pem: t.accounts.publicKeyPem,
      private_key_jwk: t.accounts.privateKeyJwk,
      created_at: t.accounts.createdAt,
      bio_text: sql`COALESCE(${t.accounts.bioText}, '')`.as("bio_text"),
    })
    .from(t.accounts)
    .where(eq(t.accounts.id, id)),
);

/**
 * The account with id $1, else the one with username $2.
 */
export const findAccountByIdOrUsername = statement<[id: string, username: string]>((id, username) =>
  qb
    .select({
      id: t.accounts.id,
      username: t.accounts.username,
      access_email: t.accounts.accessEmail,
      display_name: t.accounts.displayName,
      locked: t.accounts.locked,
      default_post_visibility: t.accounts.defaultPostVisibility,
      default_quote_policy: t.accounts.defaultQuotePolicy,
      public_key_pem: t.accounts.publicKeyPem,
      private_key_jwk: t.accounts.privateKeyJwk,
      created_at: t.accounts.createdAt,
      bio_text: sql`COALESCE(${t.accounts.bioText}, '')`.as("bio_text"),
    })
    .from(t.accounts)
    .where(or(eq(t.accounts.id, id), eq(t.accounts.username, username)))
    .orderBy(desc(sql`${t.accounts.id} = ${id}`))
    .limit(1),
);

export const findAccountByUsername = statement<[username: string]>((username) =>
  qb
    .select({
      id: t.accounts.id,
      username: t.accounts.username,
      access_email: t.accounts.accessEmail,
      display_name: t.accounts.displayName,
      locked: t.accounts.locked,
      default_post_visibility: t.accounts.defaultPostVisibility,
      default_quote_policy: t.accounts.defaultQuotePolicy,
      public_key_pem: t.accounts.publicKeyPem,
      private_key_jwk: t.accounts.privateKeyJwk,
      created_at: t.accounts.createdAt,
      bio_text: sql`COALESCE(${t.accounts.bioText}, '')`.as("bio_text"),
    })
    .from(t.accounts)
    .where(eq(t.accounts.username, username)),
);

export const findAccountSignIn = statement<[accountId: string]>((accountId) =>
  qb
    .select({ current_sign_in_at: t.accounts.currentSignInAt })
    .from(t.accounts)
    .where(eq(t.accounts.id, accountId)),
);

export const findAccountsByIdsJson = statement<[idsJson: string]>((idsJson) =>
  qb
    .select({
      id: t.accounts.id,
      username: t.accounts.username,
      access_email: t.accounts.accessEmail,
      display_name: t.accounts.displayName,
      locked: t.accounts.locked,
      default_post_visibility: t.accounts.defaultPostVisibility,
      default_quote_policy: t.accounts.defaultQuotePolicy,
      public_key_pem: t.accounts.publicKeyPem,
      private_key_jwk: t.accounts.privateKeyJwk,
      created_at: t.accounts.createdAt,
      bio_text: sql`COALESCE(${t.accounts.bioText}, '')`.as("bio_text"),
    })
    .from(t.accounts)
    .where(inJsonList(t.accounts.id, idsJson)),
);

export const findAccountsByUsernamesJson = statement<[usernamesJson: string]>((usernamesJson) =>
  qb
    .select({
      id: t.accounts.id,
      username: t.accounts.username,
      access_email: t.accounts.accessEmail,
      display_name: t.accounts.displayName,
      locked: t.accounts.locked,
      default_post_visibility: t.accounts.defaultPostVisibility,
      default_quote_policy: t.accounts.defaultQuotePolicy,
      public_key_pem: t.accounts.publicKeyPem,
      private_key_jwk: t.accounts.privateKeyJwk,
      created_at: t.accounts.createdAt,
      bio_text: sql`COALESCE(${t.accounts.bioText}, '')`.as("bio_text"),
    })
    .from(t.accounts)
    .where(inJsonList(t.accounts.username, usernamesJson)),
);

export const insertAccount = statement<
  [
    id: string,
    username: string,
    accessEmail: string,
    displayName: string,
    locked: number,
    defaultPostVisibility: string,
    defaultQuotePolicy: string,
    publicKeyPem: string,
    privateKeyJwk: string,
    createdAt: string,
    updatedAt: string,
    bioText: string,
  ]
>(
  (
    id,
    username,
    accessEmail,
    displayName,
    locked,
    defaultPostVisibility,
    defaultQuotePolicy,
    publicKeyPem,
    privateKeyJwk,
    createdAt,
    updatedAt,
    bioText,
  ) =>
    qb.insert(t.accounts).values({
      id: id,
      username: username,
      accessEmail: accessEmail,
      displayName: displayName,
      locked: locked,
      defaultPostVisibility: defaultPostVisibility,
      defaultQuotePolicy: defaultQuotePolicy,
      publicKeyPem: publicKeyPem,
      privateKeyJwk: privateKeyJwk,
      createdAt: createdAt,
      updatedAt: updatedAt,
      bioText: bioText,
    }),
);

/**
 * The next page of local accounts, by id after `afterId`, whose key pair was
 * not replaced since `before` (when the bulk rotation started).
 */
export const listAccountsDueKeyRotation = statement<
  [afterId: string, before: string, limit: number]
>((afterId, before, limit) =>
  qb
    .select({ id: t.accounts.id })
    .from(t.accounts)
    .where(
      and(
        gt(t.accounts.id, afterId),
        or(isNull(t.accounts.keyRotatedAt), lt(t.accounts.keyRotatedAt, before)),
      ),
    )
    .orderBy(asc(t.accounts.id))
    .limit(limit),
);

/**
 * Local accounts whose Better Auth user holds the admin role (roles are comma-separated).
 */
export const listAdminAccountIds = statement<[]>(() =>
  qb
    .select({ id: t.accounts.id })
    .from(t.accounts)
    .innerJoin(t.user, eq(t.user.id, t.accounts.authUserId))
    .where(sql`(',' || REPLACE(${t.user.role}, ' ', '') || ',') LIKE '%,admin,%'`)
    .orderBy(asc(t.accounts.id)),
);

export const listDirectoryAccountsByActive = statement<[limit: number, offset: number]>(
  (limit, offset) =>
    qb
      .select({
        id: t.accounts.id,
        username: t.accounts.username,
        access_email: t.accounts.accessEmail,
        display_name: t.accounts.displayName,
        locked: t.accounts.locked,
        default_post_visibility: t.accounts.defaultPostVisibility,
        default_quote_policy: t.accounts.defaultQuotePolicy,
        public_key_pem: t.accounts.publicKeyPem,
        private_key_jwk: t.accounts.privateKeyJwk,
        created_at: t.accounts.createdAt,
        bio_text: sql`COALESCE(${t.accounts.bioText}, '')`.as("bio_text"),
      })
      .from(t.accounts)
      .where(
        and(
          sql`${t.accounts.id} NOT IN (SELECT account_id FROM account_moderation)`,
          sql`${t.accounts.id} NOT IN (SELECT account_id FROM account_flags WHERE pending <> 0)`,
        ),
      )
      .orderBy(
        desc(sql`(SELECT COUNT(*) FROM statuses s WHERE s.account_id = ${t.accounts.id})`),
        desc(t.accounts.createdAt),
      )
      .limit(limit)
      .offset(offset),
);

export const listDirectoryAccountsByNew = statement<[limit: number, offset: number]>(
  (limit, offset) =>
    qb
      .select({
        id: t.accounts.id,
        username: t.accounts.username,
        access_email: t.accounts.accessEmail,
        display_name: t.accounts.displayName,
        locked: t.accounts.locked,
        default_post_visibility: t.accounts.defaultPostVisibility,
        default_quote_policy: t.accounts.defaultQuotePolicy,
        public_key_pem: t.accounts.publicKeyPem,
        private_key_jwk: t.accounts.privateKeyJwk,
        created_at: t.accounts.createdAt,
        bio_text: sql`COALESCE(${t.accounts.bioText}, '')`.as("bio_text"),
      })
      .from(t.accounts)
      .where(
        and(
          sql`${t.accounts.id} NOT IN (SELECT account_id FROM account_moderation)`,
          sql`${t.accounts.id} NOT IN (SELECT account_id FROM account_flags WHERE pending <> 0)`,
        ),
      )
      .orderBy(desc(t.accounts.createdAt))
      .limit(limit)
      .offset(offset),
);

export const listLocalAccountModerations = statement<[idsJson: string]>((idsJson) =>
  qb
    .select({
      account_id: sql`${t.accounts.id}`.as("account_id"),
      moderation: t.accountModeration.moderation,
      sensitized: sql`COALESCE(${t.accountFlags.sensitized}, 0)`.as("sensitized"),
      pending: sql`COALESCE(${t.accountFlags.pending}, 0)`.as("pending"),
      disabled: sql`COALESCE(${t.accountFlags.disabled}, 0)`.as("disabled"),
    })
    .from(t.accounts)
    .leftJoin(t.accountModeration, eq(t.accountModeration.accountId, t.accounts.id))
    .leftJoin(t.accountFlags, eq(t.accountFlags.accountId, t.accounts.id))
    .where(inJsonList(t.accounts.id, idsJson)),
);

/**
 * Replace a local account's key pair; returns the row when the account exists.
 */
export const rotateAccountKeys = statement<
  [accountId: string, publicKeyPem: string, privateKeyJwk: string, rotatedAt: string]
>((accountId, publicKeyPem, privateKeyJwk, rotatedAt) =>
  qb
    .update(t.accounts)
    .set({
      publicKeyPem: sql`${publicKeyPem}`,
      privateKeyJwk: sql`${privateKeyJwk}`,
      keyRotatedAt: sql`${rotatedAt}`,
    })
    .where(eq(t.accounts.id, accountId))
    .returning({ id: t.accounts.id }),
);

/**
 * The rows account search may list, so OFFSET counts listed accounts: not
 * pending approval, and not suspended (`searchableLocalAccounts`).
 */
export const searchAccounts = statement<[term: string, limit: number, offset: number]>(
  (term, limit, offset) =>
    qb
      .select({
        id: t.accounts.id,
        username: t.accounts.username,
        access_email: t.accounts.accessEmail,
        display_name: t.accounts.displayName,
        locked: t.accounts.locked,
        default_post_visibility: t.accounts.defaultPostVisibility,
        default_quote_policy: t.accounts.defaultQuotePolicy,
        public_key_pem: t.accounts.publicKeyPem,
        private_key_jwk: t.accounts.privateKeyJwk,
        created_at: t.accounts.createdAt,
        bio_text: sql`COALESCE(${t.accounts.bioText}, '')`.as("bio_text"),
      })
      .from(t.accounts)
      .where(
        and(
          or(
            sql`instr(lower(${t.accounts.username}), lower(${term})) > 0`,
            sql`instr(lower(${t.accounts.displayName}), lower(${term})) > 0`,
          ),
          sql`${t.accounts.id} NOT IN (SELECT account_id FROM account_flags WHERE pending <> 0)`,
          sql`${t.accounts.id} NOT IN (SELECT account_id FROM account_moderation WHERE moderation = 'Suspended')`,
        ),
      )
      .orderBy(asc(t.accounts.username))
      .limit(limit)
      .offset(offset),
);

/**
 * searchAccounts, kept to the accounts $2 follows (`following=true`).
 */
export const searchFollowedAccounts = statement<
  [term: string, followerAccountId: string, limit: number, offset: number]
>((term, followerAccountId, limit, offset) =>
  qb
    .select({
      id: t.accounts.id,
      username: t.accounts.username,
      access_email: t.accounts.accessEmail,
      display_name: t.accounts.displayName,
      locked: t.accounts.locked,
      default_post_visibility: t.accounts.defaultPostVisibility,
      default_quote_policy: t.accounts.defaultQuotePolicy,
      public_key_pem: t.accounts.publicKeyPem,
      private_key_jwk: t.accounts.privateKeyJwk,
      created_at: t.accounts.createdAt,
      bio_text: sql`COALESCE(${t.accounts.bioText}, '')`.as("bio_text"),
    })
    .from(t.accounts)
    .where(
      and(
        or(
          sql`instr(lower(${t.accounts.username}), lower(${term})) > 0`,
          sql`instr(lower(${t.accounts.displayName}), lower(${term})) > 0`,
        ),
        sql`${t.accounts.id} NOT IN (SELECT account_id FROM account_flags WHERE pending <> 0)`,
        sql`${t.accounts.id} NOT IN (SELECT account_id FROM account_moderation WHERE moderation = 'Suspended')`,
        sql`${t.accounts.id} IN (SELECT target_account_id FROM follows WHERE follower_account_id = ${followerAccountId} AND kind = 'Accepted')`,
      ),
    )
    .orderBy(asc(t.accounts.username))
    .limit(limit)
    .offset(offset),
);

export const setAccountAuthUser = statement<[accountId: string, authUserId: string]>(
  (accountId, authUserId) =>
    qb
      .update(t.accounts)
      .set({ authUserId: sql`${authUserId}` })
      .where(eq(t.accounts.id, accountId)),
);

export const setAccountLocked = statement<[locked: number, accountId: string]>(
  (locked, accountId) =>
    qb
      .update(t.accounts)
      .set({ locked: sql`${locked}` })
      .where(eq(t.accounts.id, accountId))
      .returning({ id: t.accounts.id }),
);

/**
 * Mastodon's `update_sign_in!`: a sign-in at `$4` (empty when the request
 * carries none) moves `current_sign_in_at` to it, and a request at `$2`
 * moves it to `$2` when it is unset or older than `$3`, 24 hours before
 * (`UserTrackingConcern`). A row that neither moves is not written.
 */
export const touchAccountSignIn = statement<
  [accountId: string, now: string, dueBefore: string, signedInAt: string]
>(
  (accountId, now, dueBefore, signedInAt) => sql`UPDATE ${t.accounts} SET current_sign_in_at = CASE
    WHEN MAX(COALESCE(current_sign_in_at, ''), ${signedInAt}) < ${dueBefore} THEN ${now}
    ELSE MAX(COALESCE(current_sign_in_at, ''), ${signedInAt})
  END
WHERE id = ${accountId}
  AND (COALESCE(current_sign_in_at, '') < ${dueBefore} OR COALESCE(current_sign_in_at, '') < ${signedInAt})`,
);

export const updateAccountProfile = statement<
  [displayName: string, updatedAt: string, accountId: string]
>((displayName, updatedAt, accountId) =>
  qb
    .update(t.accounts)
    .set({ displayName: sql`${displayName}`, updatedAt: sql`${updatedAt}` })
    .where(eq(t.accounts.id, accountId)),
);
