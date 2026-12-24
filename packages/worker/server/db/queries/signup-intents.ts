import { and, eq, gt, lte, or } from "drizzle-orm";
import { qb, statement } from "../builder";
import * as t from "../schema";

export const consumeSignupIntent = statement<[tokenHash: string]>((tokenHash) =>
  qb.delete(t.signupIntents).where(eq(t.signupIntents.tokenHash, tokenHash)).returning({
    username: t.signupIntents.username,
    email: t.signupIntents.email,
    expires_at: t.signupIntents.expiresAt,
  }),
);

export const deleteSignupIntentsByEmail = statement<[email: string, now: string]>((email, now) =>
  qb
    .delete(t.signupIntents)
    .where(or(eq(t.signupIntents.email, email), lte(t.signupIntents.expiresAt, now))),
);

export const findRecentSignupIntent = statement<[email: string, since: string]>((email, since) =>
  qb
    .select({ created_at: t.signupIntents.createdAt })
    .from(t.signupIntents)
    .where(and(eq(t.signupIntents.email, email), gt(t.signupIntents.createdAt, since)))
    .limit(1),
);

export const findSignupIntent = statement<[tokenHash: string]>((tokenHash) =>
  qb
    .select({
      username: t.signupIntents.username,
      email: t.signupIntents.email,
      expires_at: t.signupIntents.expiresAt,
    })
    .from(t.signupIntents)
    .where(eq(t.signupIntents.tokenHash, tokenHash)),
);

export const insertSignupIntent = statement<
  [tokenHash: string, username: string, email: string, expiresAt: string, createdAt: string]
>((tokenHash, username, email, expiresAt, createdAt) =>
  qb.insert(t.signupIntents).values({
    tokenHash: tokenHash,
    username: username,
    email: email,
    expiresAt: expiresAt,
    createdAt: createdAt,
  }),
);
