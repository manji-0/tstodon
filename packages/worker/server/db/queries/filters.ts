import { and, desc, eq, sql } from "drizzle-orm";
import { qb, statement } from "../builder";
import * as t from "../schema";

export const deleteFilter = statement<[id: string, accountId: string]>((id, accountId) =>
  qb
    .delete(t.filters)
    .where(and(eq(t.filters.id, id), eq(t.filters.accountId, accountId)))
    .returning({ id: t.filters.id }),
);

export const findFilterById = statement<[id: string, accountId: string]>((id, accountId) =>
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
    .where(and(eq(t.filters.id, id), eq(t.filters.accountId, accountId))),
);

export const insertFilter = statement<
  [
    id: string,
    accountId: string,
    phrase: string,
    contextJson: string,
    wholeWord: number,
    irreversible: number,
    expiresAt: string | null,
    keywordsJson: string,
    createdAt: string,
  ]
>(
  (
    id,
    accountId,
    phrase,
    contextJson,
    wholeWord,
    irreversible,
    expiresAt,
    keywordsJson,
    createdAt,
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
    }),
);

export const listFilters = statement<[accountId: string]>((accountId) =>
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
    .orderBy(desc(t.filters.createdAt)),
);

export const updateFilter = statement<
  [
    id: string,
    accountId: string,
    phrase: string,
    contextJson: string,
    wholeWord: number,
    irreversible: number,
    expiresAt: string | null,
    keywordsJson: string,
  ]
>((id, accountId, phrase, contextJson, wholeWord, irreversible, expiresAt, keywordsJson) =>
  qb
    .update(t.filters)
    .set({
      phrase: sql`${phrase}`,
      contextJson: sql`${contextJson}`,
      wholeWord: sql`${wholeWord}`,
      irreversible: sql`${irreversible}`,
      expiresAt: sql`${expiresAt}`,
      keywordsJson: sql`${keywordsJson}`,
    })
    .where(and(eq(t.filters.id, id), eq(t.filters.accountId, accountId)))
    .returning({ id: t.filters.id }),
);
