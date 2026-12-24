import { and, eq, lte, sql } from "drizzle-orm";
import { qb } from "../builder";
import * as t from "../schema";

export const consumeOauthAuthorizationCode = (codeHash: string) =>
  qb
    .delete(t.oauthAuthorizationCodes)
    .where(eq(t.oauthAuthorizationCodes.codeHash, codeHash))
    .returning({
      application_id: t.oauthAuthorizationCodes.applicationId,
      account_id: t.oauthAuthorizationCodes.accountId,
      redirect_uri: t.oauthAuthorizationCodes.redirectUri,
      scopes: t.oauthAuthorizationCodes.scopes,
      code_challenge: t.oauthAuthorizationCodes.codeChallenge,
      code_challenge_method: t.oauthAuthorizationCodes.codeChallengeMethod,
      expires_at: t.oauthAuthorizationCodes.expiresAt,
    });

export const deleteAuthorizationCodesOfAccount = (accountId: string, applicationId: string) =>
  qb
    .delete(t.oauthAuthorizationCodes)
    .where(
      and(
        eq(t.oauthAuthorizationCodes.accountId, accountId),
        eq(t.oauthAuthorizationCodes.applicationId, applicationId),
      ),
    );

export const deleteExpiredOauthAuthorizationCodes = (applicationId: string, now: string) =>
  qb
    .delete(t.oauthAuthorizationCodes)
    .where(
      and(
        eq(t.oauthAuthorizationCodes.applicationId, applicationId),
        lte(t.oauthAuthorizationCodes.expiresAt, now),
      ),
    );

export const insertOauthAuthorizationCode = (
  codeHash: string,
  applicationId: string,
  accountId: string,
  redirectUri: string,
  scopes: string,
  codeChallenge: string,
  codeChallengeMethod: string,
  expiresAt: string,
  createdAt: string,
) =>
  qb.insert(t.oauthAuthorizationCodes).values({
    codeHash: codeHash,
    applicationId: applicationId,
    accountId: accountId,
    redirectUri: redirectUri,
    scopes: scopes,
    codeChallenge: sql`NULLIF(${codeChallenge}, '')`,
    codeChallengeMethod: sql`NULLIF(${codeChallengeMethod}, '')`,
    expiresAt: expiresAt,
    createdAt: createdAt,
  });
