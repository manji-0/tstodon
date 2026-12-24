import { and, eq, sql } from "drizzle-orm";
import { inJsonList, qb, statement } from "../builder";
import * as t from "../schema";

export const listConversationHides = statement<[accountId: string, conversationIdsJson: string]>(
  (accountId, conversationIdsJson) =>
    qb
      .select({
        conversation_id: t.conversationHides.conversationId,
        hidden_status_id: t.conversationHides.hiddenStatusId,
      })
      .from(t.conversationHides)
      .where(
        and(
          eq(t.conversationHides.accountId, accountId),
          inJsonList(t.conversationHides.conversationId, conversationIdsJson),
        ),
      ),
);

export const purgeRemoteActorConversationHides = statement<[actorUri: string]>((actorUri) =>
  qb
    .delete(t.conversationHides)
    .where(
      sql`${t.conversationHides.conversationId} IN (SELECT id FROM remote_statuses WHERE actor_uri = ${actorUri})`,
    ),
);

export const upsertConversationHide = statement<
  [accountId: string, conversationId: string, hiddenStatusId: string, updatedAt: string]
>((accountId, conversationId, hiddenStatusId, updatedAt) =>
  qb
    .insert(t.conversationHides)
    .values({
      accountId: accountId,
      conversationId: conversationId,
      hiddenStatusId: hiddenStatusId,
      createdAt: updatedAt,
    })
    .onConflictDoUpdate({
      target: [t.conversationHides.accountId, t.conversationHides.conversationId],
      set: { hiddenStatusId: sql`excluded.hidden_status_id` },
    }),
);
