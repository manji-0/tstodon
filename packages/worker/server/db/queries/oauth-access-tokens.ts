import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import { qb, statement } from "../builder";
import * as t from "../schema";

export const deleteAuthorizedApplicationTokens = statement<
  [accountId: string, applicationId: string]
>((accountId, applicationId) =>
  qb
    .delete(t.oauthAccessTokens)
    .where(
      and(
        eq(t.oauthAccessTokens.accountId, accountId),
        eq(t.oauthAccessTokens.applicationId, applicationId),
        isNull(t.oauthAccessTokens.webSessionId),
      ),
    ),
);

export const deleteOauthAccessToken = statement<[tokenHash: string, applicationId: string]>(
  (tokenHash, applicationId) =>
    qb
      .delete(t.oauthAccessTokens)
      .where(
        and(
          eq(t.oauthAccessTokens.tokenHash, tokenHash),
          eq(t.oauthAccessTokens.applicationId, applicationId),
        ),
      ),
);

export const ensureWebAccessToken = statement<
  [
    id: string,
    tokenHash: string,
    applicationId: string,
    accountId: string,
    scopes: string,
    webSessionId: string,
    createdAt: string,
  ]
>(
  (
    id,
    tokenHash,
    applicationId,
    accountId,
    scopes,
    webSessionId,
    createdAt,
  ) => sql`INSERT OR IGNORE INTO ${t.oauthAccessTokens} (id, token_hash, application_id, account_id, scopes, web_session_id, created_at)
VALUES (${id}, ${tokenHash}, ${applicationId}, ${accountId}, ${scopes}, ${webSessionId}, ${createdAt})`,
);

export const findAccessTokenAccount = statement<[tokenHash: string]>((tokenHash) =>
  qb
    .select({
      token_id: sql`${t.oauthAccessTokens.id}`.as("token_id"),
      application_id: t.oauthAccessTokens.applicationId,
      scopes: t.oauthAccessTokens.scopes,
      account_id: t.oauthAccessTokens.accountId,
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
      auth_role: sql`${t.user.role}`.as("auth_role"),
      moderation: t.accountModeration.moderation,
      sensitized: sql`COALESCE(${t.accountFlags.sensitized}, 0)`.as("sensitized"),
      pending: sql`COALESCE(${t.accountFlags.pending}, 0)`.as("pending"),
      disabled: sql`COALESCE(${t.accountFlags.disabled}, 0)`.as("disabled"),
      web_session_id: t.oauthAccessTokens.webSessionId,
      web_session_expires_at: sql`${t.session.expiresAt}`.as("web_session_expires_at"),
      moved_account_id: sql`${t.accountMoves.accountId}`.as("moved_account_id"),
    })
    .from(t.oauthAccessTokens)
    .leftJoin(t.accounts, eq(t.accounts.id, t.oauthAccessTokens.accountId))
    .leftJoin(t.user, eq(t.user.id, t.accounts.authUserId))
    .leftJoin(t.accountModeration, eq(t.accountModeration.accountId, t.oauthAccessTokens.accountId))
    .leftJoin(t.accountFlags, eq(t.accountFlags.accountId, t.oauthAccessTokens.accountId))
    .leftJoin(t.session, eq(t.session.id, t.oauthAccessTokens.webSessionId))
    .leftJoin(
      t.accountMoves,
      and(
        eq(t.accountMoves.accountId, t.oauthAccessTokens.accountId),
        isNull(t.accountMoves.cancelledAt),
      ),
    )
    .where(eq(t.oauthAccessTokens.tokenHash, tokenHash)),
);

export const insertOauthAccessToken = statement<
  [
    id: string,
    tokenHash: string,
    applicationId: string,
    accountId: string,
    scopes: string,
    createdAt: string,
  ]
>((id, tokenHash, applicationId, accountId, scopes, createdAt) =>
  qb.insert(t.oauthAccessTokens).values({
    id: id,
    tokenHash: tokenHash,
    applicationId: applicationId,
    accountId: sql`NULLIF(${accountId}, '')`,
    scopes: scopes,
    createdAt: createdAt,
  }),
);

/**
 * The tokens an account gave to apps. The web app's own tokens
 * (`web_session_id`) belong to browser sessions and are not apps.
 */
export const listAuthorizedApplicationTokens = statement<[accountId: string]>((accountId) =>
  qb
    .select({
      application_id: t.oauthAccessTokens.applicationId,
      name: t.oauthApplications.name,
      website: t.oauthApplications.website,
      scopes: t.oauthAccessTokens.scopes,
      created_at: t.oauthAccessTokens.createdAt,
    })
    .from(t.oauthAccessTokens)
    .innerJoin(t.oauthApplications, eq(t.oauthApplications.id, t.oauthAccessTokens.applicationId))
    .where(
      and(eq(t.oauthAccessTokens.accountId, accountId), isNull(t.oauthAccessTokens.webSessionId)),
    )
    .orderBy(desc(t.oauthAccessTokens.createdAt), asc(t.oauthAccessTokens.id)),
);
