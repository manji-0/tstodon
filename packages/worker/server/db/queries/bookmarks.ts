import { and, eq, or, sql } from "drizzle-orm";
import { qb, statement } from "../builder";
import * as t from "../schema";

export const deleteBookmark = statement<
  [accountId: string, localStatusId: string | null, remoteStatusId: string | null]
>((accountId, localStatusId, remoteStatusId) =>
  qb
    .delete(t.bookmarks)
    .where(
      and(
        eq(t.bookmarks.accountId, accountId),
        or(
          sql`${t.bookmarks.localStatusId} = ${localStatusId}`,
          sql`${t.bookmarks.remoteStatusId} = ${remoteStatusId}`,
        ),
      ),
    )
    .returning({ id: t.bookmarks.id }),
);

export const insertBookmarkOrIgnore = statement<
  [
    id: string,
    accountId: string,
    localStatusId: string | null,
    remoteStatusId: string | null,
    createdAt: string,
  ]
>(
  (
    id,
    accountId,
    localStatusId,
    remoteStatusId,
    createdAt,
  ) => sql`INSERT OR IGNORE INTO ${t.bookmarks} (id, account_id, local_status_id, remote_status_id, created_at)
VALUES (${id}, ${accountId}, ${localStatusId}, ${remoteStatusId}, ${createdAt})`,
);
