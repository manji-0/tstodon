import { and, eq, sql } from "drizzle-orm";
import { qb, statement } from "../builder";
import * as t from "../schema";

export const deleteAnnouncementReaction = statement<
  [accountId: string, announcementId: string, reactionName: string]
>((accountId, announcementId, reactionName) =>
  qb
    .delete(t.accountAnnouncementReactions)
    .where(
      and(
        eq(t.accountAnnouncementReactions.accountId, accountId),
        eq(t.accountAnnouncementReactions.announcementId, announcementId),
        eq(t.accountAnnouncementReactions.reactionName, reactionName),
      ),
    )
    .returning({ reaction_name: t.accountAnnouncementReactions.reactionName }),
);

export const listAnnouncementReactions = statement<[accountId: string]>(
  (accountId) => sql`SELECT
    announcement_id,
    reaction_name,
    COUNT(*) AS count,
    MAX(CASE WHEN account_id = ${accountId} THEN 1 ELSE 0 END) AS me
FROM ${t.accountAnnouncementReactions}
GROUP BY announcement_id, reaction_name`,
);

export const upsertAnnouncementReaction = statement<
  [accountId: string, announcementId: string, reactionName: string, now: string]
>((accountId, announcementId, reactionName, now) =>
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
      set: { updatedAt: sql`${now}` },
    }),
);
