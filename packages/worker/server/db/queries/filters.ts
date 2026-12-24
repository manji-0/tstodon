import { and, desc, eq } from "drizzle-orm";
import { qb } from "../builder";
import * as t from "../schema";

export const deleteFilter = (id: string, accountId: string) =>
  qb
    .delete(t.filters)
    .where(and(eq(t.filters.id, id), eq(t.filters.accountId, accountId)))
    .returning({ id: t.filters.id });

export const findFilterById = (id: string, accountId: string) =>
  qb
    .select({
      id: t.filters.id,
      account_id: t.filters.accountId,
      phrase: t.filters.phrase,
      context_json: t.filters.contextJson,
      whole_word: t.filters.wholeWord,
      irreversible: t.filters.irreversible,
      expires_at: t.filters.expiresAt,
      keywords_json: t.filters.keywordsJson,
    })
    .from(t.filters)
    .where(and(eq(t.filters.id, id), eq(t.filters.accountId, accountId)));

export const insertFilter = (
  id: string,
  accountId: string,
  phrase: string,
  contextJson: string,
  wholeWord: number,
  irreversible: number,
  expiresAt: string | null,
  keywordsJson: string,
  createdAt: string,
) =>
  qb.insert(t.filters).values({
    id: id,
    accountId: accountId,
    phrase: phrase,
    contextJson: contextJson,
    wholeWord: wholeWord,
    irreversible: irreversible,
    expiresAt: expiresAt,
    keywordsJson: keywordsJson,
    createdAt: createdAt,
  });

export const listFilters = (accountId: string) =>
  qb
    .select({
      id: t.filters.id,
      account_id: t.filters.accountId,
      phrase: t.filters.phrase,
      context_json: t.filters.contextJson,
      whole_word: t.filters.wholeWord,
      irreversible: t.filters.irreversible,
      expires_at: t.filters.expiresAt,
      keywords_json: t.filters.keywordsJson,
    })
    .from(t.filters)
    .where(eq(t.filters.accountId, accountId))
    .orderBy(desc(t.filters.createdAt));

export const updateFilter = (
  id: string,
  accountId: string,
  phrase: string,
  contextJson: string,
  wholeWord: number,
  irreversible: number,
  expiresAt: string | null,
  keywordsJson: string,
) =>
  qb
    .update(t.filters)
    .set({
      phrase: phrase,
      contextJson: contextJson,
      wholeWord: wholeWord,
      irreversible: irreversible,
      expiresAt: expiresAt,
      keywordsJson: keywordsJson,
    })
    .where(and(eq(t.filters.id, id), eq(t.filters.accountId, accountId)))
    .returning({ id: t.filters.id });
