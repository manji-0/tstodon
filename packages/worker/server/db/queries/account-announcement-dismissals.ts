import { eq, sql } from "drizzle-orm";
import { qb, statement } from "../builder";
import * as t from "../schema";

export const listAnnouncementDismissals = statement<[accountId: string]>((accountId) =>
  qb
    .select({ announcement_id: t.accountAnnouncementDismissals.announcementId })
    .from(t.accountAnnouncementDismissals)
    .where(eq(t.accountAnnouncementDismissals.accountId, accountId)),
);

export const upsertAnnouncementDismissal = statement<
  [accountId: string, announcementId: string, now: string]
>((accountId, announcementId, now) =>
  qb
    .insert(t.accountAnnouncementDismissals)
    .values({
      accountId: accountId,
      announcementId: announcementId,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [
        t.accountAnnouncementDismissals.accountId,
        t.accountAnnouncementDismissals.announcementId,
      ],
      set: { updatedAt: sql`${now}` },
    }),
);
