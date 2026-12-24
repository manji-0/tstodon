import { and, desc, eq, sql } from "drizzle-orm";
import { qb, statement } from "../builder";
import * as t from "../schema";

export const countPinnedStatuses = statement<[accountId: string]>((accountId) =>
  qb
    .select({ count: sql`COUNT(*)`.as("count") })
    .from(t.statusPins)
    .where(eq(t.statusPins.accountId, accountId)),
);

export const isStatusPinned = statement<[accountId: string, statusId: string]>(
  (accountId, statusId) =>
    qb
      .select({ present: sql`1`.as("present") })
      .from(t.statusPins)
      .where(and(eq(t.statusPins.accountId, accountId), eq(t.statusPins.statusId, statusId)))
      .limit(1),
);

export const listPinnedStatuses = statement<[accountId: string]>((accountId) =>
  qb
    .select({
      id: t.statuses.id,
      account_id: t.statuses.accountId,
      kind: t.statuses.kind,
      reblog_of_id: t.statuses.reblogOfId,
      reblog_of_remote_id: t.statuses.reblogOfRemoteId,
      in_reply_to_id: t.statuses.inReplyToId,
      content_text: t.statuses.contentText,
      content_html: sql`COALESCE(${t.statuses.contentHtml}, '')`.as("content_html"),
      visibility: t.statuses.visibility,
      sensitive: t.statuses.sensitive,
      spoiler_text: sql`COALESCE(${t.statuses.spoilerText}, '')`.as("spoiler_text"),
      language: t.statuses.language,
      created_at: t.statuses.createdAt,
      updated_at: t.statuses.updatedAt,
      poll_id: t.statuses.pollId,
    })
    .from(t.statusPins)
    .innerJoin(t.statuses, eq(t.statuses.id, t.statusPins.statusId))
    .where(eq(t.statusPins.accountId, accountId))
    .orderBy(desc(t.statusPins.createdAt), desc(t.statuses.id)),
);

export const pinStatus = statement<[accountId: string, statusId: string, createdAt: string]>(
  (accountId, statusId, createdAt) =>
    qb
      .insert(t.statusPins)
      .values({ accountId: accountId, statusId: statusId, createdAt: createdAt })
      .onConflictDoNothing({ target: [t.statusPins.accountId, t.statusPins.statusId] }),
);

export const unpinStatus = statement<[accountId: string, statusId: string]>((accountId, statusId) =>
  qb
    .delete(t.statusPins)
    .where(and(eq(t.statusPins.accountId, accountId), eq(t.statusPins.statusId, statusId)))
    .returning({ status_id: t.statusPins.statusId }),
);
