import { and, eq, sql } from "drizzle-orm";
import { inJsonList, qb } from "../builder";
import * as t from "../schema";

export const listConversationReads = (accountId: string, conversationIdsJson: string) =>
  qb
    .select({
      conversation_id: t.conversationReads.conversationId,
      last_read_status_id: t.conversationReads.lastReadStatusId,
    })
    .from(t.conversationReads)
    .where(
      and(
        eq(t.conversationReads.accountId, accountId),
        inJsonList(t.conversationReads.conversationId, conversationIdsJson),
      ),
    );

export const purgeRemoteActorConversationReads = (actorUri: string) =>
  qb
    .delete(t.conversationReads)
    .where(
      sql`${t.conversationReads.conversationId} IN (SELECT id FROM remote_statuses WHERE actor_uri = ${actorUri})`,
    );

export const upsertConversationRead = (
  accountId: string,
  conversationId: string,
  lastReadStatusId: string,
  updatedAt: string,
) =>
  qb
    .insert(t.conversationReads)
    .values({
      accountId: accountId,
      conversationId: conversationId,
      lastReadStatusId: lastReadStatusId,
      updatedAt: updatedAt,
    })
    .onConflictDoUpdate({
      target: [t.conversationReads.accountId, t.conversationReads.conversationId],
      set: {
        lastReadStatusId: sql`excluded.last_read_status_id`,
        updatedAt: sql`excluded.updated_at`,
      },
    });
