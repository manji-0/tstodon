import { and, eq, or, sql } from "drizzle-orm";
import { qb } from "../builder";
import * as t from "../schema";

export const deleteFavourite = (
  accountId: string,
  localStatusId: string | null,
  remoteStatusId: string | null,
) =>
  qb
    .delete(t.favourites)
    .where(
      and(
        eq(t.favourites.accountId, accountId),
        or(
          sql`${t.favourites.localStatusId} = ${localStatusId}`,
          sql`${t.favourites.remoteStatusId} = ${remoteStatusId}`,
        ),
      ),
    )
    .returning({ id: t.favourites.id });

export const insertFavouriteOrIgnore = (
  id: string,
  accountId: string,
  localStatusId: string | null,
  remoteStatusId: string | null,
  createdAt: string,
) => sql`INSERT OR IGNORE INTO ${t.favourites} (id, account_id, local_status_id, remote_status_id, created_at)
VALUES (${id}, ${accountId}, ${localStatusId}, ${remoteStatusId}, ${createdAt})
RETURNING id`;
