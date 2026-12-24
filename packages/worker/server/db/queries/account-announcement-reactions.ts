import { and, eq, sql } from "drizzle-orm";
import { qb } from "../builder";
import * as t from "../schema";

export const deleteAnnouncementReaction = (
  accountId: string,
  announcementId: string,
  reactionName: string,
) =>
  qb
    .delete(t.accountAnnouncementReactions)
    .where(
      and(
        eq(t.accountAnnouncementReactions.accountId, accountId),
        eq(t.accountAnnouncementReactions.announcementId, announcementId),
        eq(t.accountAnnouncementReactions.reactionName, reactionName),
      ),
    )
    .returning({ reaction_name: t.accountAnnouncementReactions.reactionName });

export const listAnnouncementReactions = (accountId: string) => sql`SELECT
    announcement_id,
    reaction_name,
    COUNT(*) AS count,
    MAX(CASE WHEN account_id = ${accountId} THEN 1 ELSE 0 END) AS me
FROM ${t.accountAnnouncementReactions}
GROUP BY announcement_id, reaction_name`;

export const upsertAnnouncementReaction = (
  accountId: string,
  announcementId: string,
  reactionName: string,
  now: string,
) =>
  qb
    .insert(t.accountAnnouncementReactions)
    .values({
      accountId: accountId,
      announcementId: announcementId,
      reactionName: reactionName,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [
        t.accountAnnouncementReactions.accountId,
        t.accountAnnouncementReactions.announcementId,
        t.accountAnnouncementReactions.reactionName,
      ],
      set: { updatedAt: now },
    });
