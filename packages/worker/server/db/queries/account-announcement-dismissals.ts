import { eq } from "drizzle-orm";
import { qb } from "../builder";
import * as t from "../schema";

export const listAnnouncementDismissals = (accountId: string) =>
  qb
    .select({ announcement_id: t.accountAnnouncementDismissals.announcementId })
    .from(t.accountAnnouncementDismissals)
    .where(eq(t.accountAnnouncementDismissals.accountId, accountId));

export const upsertAnnouncementDismissal = (
  accountId: string,
  announcementId: string,
  now: string,
) =>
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
      set: { updatedAt: now },
    });
