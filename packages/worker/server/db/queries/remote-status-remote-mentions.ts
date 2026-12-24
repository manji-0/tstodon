import { asc, eq, sql } from "drizzle-orm";
import { inJsonList, qb, statement } from "../builder";
import * as t from "../schema";

/**
 * Forget the remote actors a cached remote note mentions, before they are written again.
 */
export const deleteRemoteStatusRemoteMentions = statement<[statusId: string]>((statusId) =>
  qb
    .delete(t.remoteStatusRemoteMentions)
    .where(eq(t.remoteStatusRemoteMentions.statusId, statusId)),
);

export const insertRemoteStatusRemoteMentionsJson = statement<
  [statusId: string, actorUrisJson: string]
>(
  (
    statusId,
    actorUrisJson,
  ) => sql`INSERT OR IGNORE INTO ${t.remoteStatusRemoteMentions} (status_id, actor_uri)
SELECT ${statusId}, value FROM json_each(${actorUrisJson}) ORDER BY key`,
);

/**
 * The remote actors each remote note mentions, in the order they were stored.
 */
export const listRemoteStatusRemoteMentions = statement<[idsJson: string]>((idsJson) =>
  qb
    .select({
      status_id: t.remoteStatusRemoteMentions.statusId,
      actor_uri: t.remoteStatusRemoteMentions.actorUri,
    })
    .from(t.remoteStatusRemoteMentions)
    .where(inJsonList(t.remoteStatusRemoteMentions.statusId, idsJson))
    .orderBy(asc(sql`rowid`)),
);
