import { and, eq, gt, lte, or } from "drizzle-orm";
import { qb } from "../builder";
import * as t from "../schema";

export const consumeSignupIntent = (tokenHash: string) =>
  qb.delete(t.signupIntents).where(eq(t.signupIntents.tokenHash, tokenHash)).returning({
    username: t.signupIntents.username,
    email: t.signupIntents.email,
    expires_at: t.signupIntents.expiresAt,
  });

export const deleteSignupIntentsByEmail = (email: string, now: string) =>
  qb
    .delete(t.signupIntents)
    .where(or(eq(t.signupIntents.email, email), lte(t.signupIntents.expiresAt, now)));

export const findRecentSignupIntent = (email: string, since: string) =>
  qb
    .select({ created_at: t.signupIntents.createdAt })
    .from(t.signupIntents)
    .where(and(eq(t.signupIntents.email, email), gt(t.signupIntents.createdAt, since)))
    .limit(1);

export const findSignupIntent = (tokenHash: string) =>
  qb
    .select({
      username: t.signupIntents.username,
      email: t.signupIntents.email,
      expires_at: t.signupIntents.expiresAt,
    })
    .from(t.signupIntents)
    .where(eq(t.signupIntents.tokenHash, tokenHash));

export const insertSignupIntent = (
  tokenHash: string,
  username: string,
  email: string,
  expiresAt: string,
  createdAt: string,
) =>
  qb.insert(t.signupIntents).values({
    tokenHash: tokenHash,
    username: username,
    email: email,
    expiresAt: expiresAt,
    createdAt: createdAt,
  });
