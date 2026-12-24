import { and, asc, eq, sql } from "drizzle-orm";
import { inJsonList, literal, notInJsonList, qb, statement } from "../builder";
import * as t from "../schema";

/**
 * A real mention promotes a silent one, as Mastodon upserts `mentions.silent`.
 * One statement however many accounts, in the order the note names them.
 */
export const insertRemoteStatusMentionsJson = statement<[statusId: string, accountIdsJson: string]>(
  (
    statusId,
    accountIdsJson,
  ) => sql`INSERT INTO ${t.remoteStatusMentions} (status_id, account_id, silent)
SELECT ${statusId}, value, 0 FROM json_each(${accountIdsJson}) WHERE true ORDER BY key
ON CONFLICT(status_id, account_id) DO UPDATE SET silent = 0`,
);

/**
 * A silent mention never replaces one the note already addressed them with.
 */
export const insertSilentRemoteStatusMentionsJson = statement<
  [statusId: string, accountIdsJson: string]
>(
  (
    statusId,
    accountIdsJson,
  ) => sql`INSERT OR IGNORE INTO ${t.remoteStatusMentions} (status_id, account_id, silent)
SELECT ${statusId}, value, 1 FROM json_each(${accountIdsJson}) ORDER BY key`,
);

export const listRemoteActorAddressedHomeEntries = statement<[actorUri: string, limit: number]>(
  (actorUri, limit) => sql`SELECT m.status_id, m.account_id FROM (
  SELECT id FROM ${t.remoteStatuses}
  WHERE actor_uri = ${actorUri} AND visibility IN ('limited', 'direct')
  ORDER BY id DESC LIMIT ${limit}
) s
CROSS JOIN ${t.remoteStatusMentions} m ON m.status_id = s.id
WHERE EXISTS (
  SELECT 1 FROM ${t.outboundFollows} f
  WHERE f.account_id = m.account_id AND f.actor_uri = ${actorUri} AND f.state = 'Accepted'
)
ORDER BY m.status_id DESC, m.account_id`,
);

export const listRemoteStatusMentions = statement<[idsJson: string]>((idsJson) =>
  qb
    .select({
      status_id: t.remoteStatusMentions.statusId,
      account_id: t.remoteStatusMentions.accountId,
    })
    .from(t.remoteStatusMentions)
    .where(inJsonList(t.remoteStatusMentions.statusId, idsJson)),
);

/**
 * The local accounts each remote note mentions, in the order they were
 * stored, without the silent mentions that only grant access to the note
 * (Mastodon's `active_mentions`).
 */
export const listShownRemoteStatusMentions = statement<[idsJson: string]>((idsJson) =>
  qb
    .select({
      status_id: t.remoteStatusMentions.statusId,
      account_id: t.remoteStatusMentions.accountId,
    })
    .from(t.remoteStatusMentions)
    .where(
      and(
        inJsonList(t.remoteStatusMentions.statusId, idsJson),
        eq(t.remoteStatusMentions.silent, literal(0)),
      ),
    )
    .orderBy(asc(sql`rowid`)),
);

/**
 * A real mention the note no longer carries becomes silent, as Mastodon's
 * `ProcessStatusUpdateService#update_mentions!`: the account keeps its access
 * to the note and leaves its mentions.
 */
export const silenceRemoteStatusMentionsExcept = statement<
  [statusId: string, mentionedIdsJson: string]
>((statusId, mentionedIdsJson) =>
  qb
    .update(t.remoteStatusMentions)
    .set({ silent: 1 })
    .where(
      and(
        eq(t.remoteStatusMentions.statusId, statusId),
        eq(t.remoteStatusMentions.silent, literal(0)),
        notInJsonList(t.remoteStatusMentions.accountId, mentionedIdsJson),
      ),
    ),
);
