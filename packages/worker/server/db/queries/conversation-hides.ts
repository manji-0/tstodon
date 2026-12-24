import { and, eq, sql } from "drizzle-orm";
import { inJsonList, qb } from "../builder";
import * as t from "../schema";

export const listConversationHides = (accountId: string, conversationIdsJson: string) =>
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
    );

export const purgeRemoteActorConversationHides = (actorUri: string) =>
  qb
    .delete(t.conversationHides)
    .where(
      sql`${t.conversationHides.conversationId} IN (SELECT id FROM remote_statuses WHERE actor_uri = ${actorUri})`,
    );

export const upsertConversationHide = (
  accountId: string,
  conversationId: string,
  hiddenStatusId: string,
  updatedAt: string,
) =>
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
    });
