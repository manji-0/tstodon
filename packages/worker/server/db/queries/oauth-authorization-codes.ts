import { and, eq, lte, sql } from "drizzle-orm";
import { qb, statement } from "../builder";
import * as t from "../schema";

export const consumeOauthAuthorizationCode = statement<[codeHash: string]>((codeHash) =>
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
    }),
);

export const deleteAuthorizationCodesOfAccount = statement<
  [accountId: string, applicationId: string]
>((accountId, applicationId) =>
  qb
    .delete(t.oauthAuthorizationCodes)
    .where(
      and(
        eq(t.oauthAuthorizationCodes.accountId, accountId),
        eq(t.oauthAuthorizationCodes.applicationId, applicationId),
      ),
    ),
);

export const deleteExpiredOauthAuthorizationCodes = statement<[applicationId: string, now: string]>(
  (applicationId, now) =>
    qb
      .delete(t.oauthAuthorizationCodes)
      .where(
        and(
          eq(t.oauthAuthorizationCodes.applicationId, applicationId),
          lte(t.oauthAuthorizationCodes.expiresAt, now),
        ),
      ),
);

export const insertOauthAuthorizationCode = statement<
  [
    codeHash: string,
    applicationId: string,
    accountId: string,
    redirectUri: string,
    scopes: string,
    codeChallenge: string,
    codeChallengeMethod: string,
    expiresAt: string,
    createdAt: string,
  ]
>(
  (
    codeHash,
    applicationId,
    accountId,
    redirectUri,
    scopes,
    codeChallenge,
    codeChallengeMethod,
    expiresAt,
    createdAt,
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
    }),
);
