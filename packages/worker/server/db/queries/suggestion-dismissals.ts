import { qb, statement } from "../builder";
import * as t from "../schema";

export const dismissSuggestion = statement<
  [accountId: string, targetAccountId: string, now: string]
>((accountId, targetAccountId, now) =>
  qb
    .insert(t.suggestionDismissals)
    .values({ accountId: accountId, targetAccountId: targetAccountId, createdAt: now })
    .onConflictDoNothing({
      target: [t.suggestionDismissals.accountId, t.suggestionDismissals.targetAccountId],
    }),
);
