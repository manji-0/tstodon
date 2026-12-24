import { qb } from "../builder";
import * as t from "../schema";

export const dismissSuggestion = (accountId: string, targetAccountId: string, now: string) =>
  qb
    .insert(t.suggestionDismissals)
    .values({ accountId: accountId, targetAccountId: targetAccountId, createdAt: now })
    .onConflictDoNothing({
      target: [t.suggestionDismissals.accountId, t.suggestionDismissals.targetAccountId],
    });
