import {
  RemoteBoost,
  type RemoteBoostValue,
  UndoneBeforeArrival,
  Visibility,
} from "@tstodon/domain";
import { schemaResult, warmSchemas } from "@tstodon/core";
import { sql } from "drizzle-orm";
import type { Result } from "neverthrow";
import { z } from "zod";
import { nowIso } from "./clock";
import { type RepositoryError, runD1 } from "./d1";
import {
  deleteRemoteBoostByActivity as deleteRemoteBoostByActivitySql,
  findRemoteBoostById as findRemoteBoostByIdSql,
  insertRemoteBoost as insertRemoteBoostSql,
} from "./db/queries/remote-boosts";
import { type IdCursor, idCursorFragment } from "./id-cursor";
import { feedFollowSql, type FollowedFeed, mentionsBlockedOrMutedSql } from "./followed-feed";
import { suppressedAccountIds, suppressedActorUris } from "./block-mute-store";
import { domainSuspendedActorSql } from "./domain-hidden-actors";
import { visibilitySql } from "./sql-enums";
import { CountedRow, d1PrepareTyped, queryTyped } from "./typed-sql";

const IdRow = z.object({ id: z.string() });

/** The boosted status (`ls` or `rs`) is public or unlisted: anyone may see it. */
const OPEN_TARGET_SQL = sql`COALESCE(ls.visibility, rs.visibility) IN ('public', 'unlisted')`;

/**
 * The boosted status is one a boost (`b`) may show: an open one, or the
 * booster's own followers-only one. The second is for the booster's followers
 * only, and the row's own visibility does not say so: a status can be narrowed
 * after a public boost of it was stored. A query that uses this either reads
 * for a follower, or asks `OPEN_TARGET_SQL` of what it shows to anyone else.
 */
const BOOSTABLE_TARGET_SQL = sql`(
  ${OPEN_TARGET_SQL}
  OR (rs.visibility = 'private' AND rs.actor_uri = b.actor_uri)
)`;

const RemoteBoostRowSchema = z.object({
  id: z.string().min(1),
  actor_uri: z.string().min(1),
  activity_id: z.string().min(1),
  local_status_id: z.string().nullable(),
  remote_status_id: z.string().nullable(),
  visibility: z.string().min(1),
  published_at: z.string().min(1),
});

const parseRemoteBoostRow = schemaResult(RemoteBoostRowSchema);

const boostFromRow = (row: z.infer<typeof RemoteBoostRowSchema>): RemoteBoostValue | undefined => {
  const visibility = Visibility.fromParam(row.visibility);
  const boost = RemoteBoost.parse({
    kind: "RemoteBoost",
    id: row.id,
    actorUri: row.actor_uri,
    activityId: row.activity_id,
    target: row.local_status_id
      ? { kind: "LocalStatus", statusId: row.local_status_id }
      : { kind: "RemoteStatus", statusId: row.remote_status_id },
    visibility: visibility.isOk() ? visibility.value : undefined,
    publishedAt: row.published_at,
  });
  return boost.isOk() ? boost.value : undefined;
};

/** A stored boost, or nothing for a row that does not read back as one. */
const remoteBoostFromRow = (raw: unknown): RemoteBoostValue | undefined => {
  const row = parseRemoteBoostRow(raw);
  return row.isOk() ? boostFromRow(row.value) : undefined;
};

/**
 * Record a boost; `true` only when it is new (a redelivery or a second boost
 * of the status answers `false`). An Announce whose `Undo` came first is
 * dropped and answers `false`.
 */
export const insertRemoteBoost = async (
  db: D1Database,
  boost: RemoteBoostValue,
  nowMs: number = Date.now(),
): Promise<Result<boolean, RepositoryError>> =>
  runD1(async () => {
    const rows = await queryTyped(
      db,
      insertRemoteBoostSql(
        boost.id,
        boost.actorUri,
        boost.activityId,
        boost.target.kind === "LocalStatus" ? boost.target.statusId : null,
        boost.target.kind === "RemoteStatus" ? boost.target.statusId : null,
        visibilitySql(boost.visibility),
        boost.publishedAt,
        new Date(nowMs).toISOString(),
        UndoneBeforeArrival.forgottenBefore(nowMs),
      ),
      CountedRow,
    );
    return rows.length > 0;
  });

/**
 * Drop the boost an `Undo` names, only when `actorUri` (the Undo's signer)
 * made it. Resolves to the dropped boost's id, if there was one.
 */
export const deleteRemoteBoostByActivity = async (
  db: D1Database,
  activityId: string,
  actorUri: string,
): Promise<Result<string | undefined, RepositoryError>> =>
  runD1(async () => {
    const rows = await queryTyped(db, deleteRemoteBoostByActivitySql(activityId, actorUri), IdRow);
    return rows[0]?.id;
  });

export const findRemoteBoostById = async (
  db: D1Database,
  id: string,
): Promise<Result<RemoteBoostValue | undefined, RepositoryError>> =>
  runD1(async () => {
    const rows = await queryTyped(db, findRemoteBoostByIdSql(id), RemoteBoostRowSchema);
    return rows[0] === undefined ? undefined : boostFromRow(rows[0]);
  });

/**
 * Boosts on one of the account's followed feeds (home or a list): those of
 * remote actors it follows (accepted, with reblogs shown) on that feed, newest
 * first. The boosted status must be one a boost may show; a block or mute
 * of the booster or of the original author hides the boost, as does a domain
 * block or suspension of either, and a block or mute of an account the boosted
 * status mentions.
 */
export const listFollowedRemoteBoosts = async (
  db: D1Database,
  accountId: string,
  feed: FollowedFeed,
  limit: number,
  cursor: IdCursor = {},
): Promise<Result<RemoteBoostValue[], RepositoryError>> =>
  runD1(async () => {
    const now = nowIso();
    const { where, order } = idCursorFragment(cursor);
    const follows = feedFollowSql(feed);
    const mentions = mentionsBlockedOrMutedSql(accountId, now, {
      local: sql`b.local_status_id`,
      remote: sql`b.remote_status_id`,
    });
    const boostedActor = sql`COALESCE(rs.actor_uri, '')`;
    const { results } = await d1PrepareTyped(
      db,
      sql`SELECT * FROM (
           SELECT b.id, b.actor_uri, b.activity_id, b.local_status_id, b.remote_status_id,
                  b.visibility, b.published_at
           FROM remote_boosts b
           JOIN outbound_follows f
             ON f.actor_uri = b.actor_uri AND f.account_id = ${accountId} AND f.state = 'Accepted'
                AND f.reblogs <> 0 ${follows}
           LEFT JOIN statuses ls ON ls.id = b.local_status_id
           LEFT JOIN remote_statuses rs ON rs.id = b.remote_status_id
           WHERE ${BOOSTABLE_TARGET_SQL}
             AND (ls.id IS NULL OR ls.account_id NOT IN ${suppressedAccountIds(accountId, now)})
             AND b.actor_uri NOT IN ${suppressedActorUris(accountId, now)}
             AND ${boostedActor} NOT IN ${suppressedActorUris(accountId, now)}
             AND NOT ${domainSuspendedActorSql(sql`b.actor_uri`, accountId)}
             AND NOT ${domainSuspendedActorSql(boostedActor, accountId)}
             AND NOT ${mentions}
         ) WHERE 1 = 1 ${where} ${order} LIMIT ${limit}`,
    ).all();
    return (results ?? []).flatMap((raw) => remoteBoostFromRow(raw) ?? []);
  });

/**
 * A remote actor's boosts on its profile, newest first, as the viewer may see
 * them: a followers-only boost, and any boost of a followers-only status, only
 * by the actor's accepted followers. The
 * boosted status must be one a boost may show, and a block or mute of its
 * author, or a domain block or suspension of that author's domain, hides it.
 */
export const listActorRemoteBoosts = async (
  db: D1Database,
  actorUri: string,
  viewerId: string | undefined,
  limit: number,
  cursor: IdCursor = {},
): Promise<Result<RemoteBoostValue[], RepositoryError>> =>
  runD1(async () => {
    const viewer = viewerId ?? "";
    const now = nowIso();
    const { where, order } = idCursorFragment(cursor);
    const boostedActor = sql`COALESCE(rs.actor_uri, '')`;
    const { results } = await d1PrepareTyped(
      db,
      sql`SELECT * FROM (
           SELECT b.id, b.actor_uri, b.activity_id, b.local_status_id, b.remote_status_id,
                  b.visibility, b.published_at
           FROM remote_boosts b
           LEFT JOIN statuses ls ON ls.id = b.local_status_id
           LEFT JOIN remote_statuses rs ON rs.id = b.remote_status_id
           WHERE b.actor_uri = ${actorUri}
             AND ((b.visibility IN ('public', 'unlisted') AND ${OPEN_TARGET_SQL}) OR EXISTS (
               SELECT 1 FROM outbound_follows f
               WHERE f.account_id = ${viewer} AND f.actor_uri = b.actor_uri AND f.state = 'Accepted'
             ))
             AND ${BOOSTABLE_TARGET_SQL}
             AND (ls.id IS NULL OR ls.account_id NOT IN ${suppressedAccountIds(viewer, now)})
             AND ${boostedActor} NOT IN ${suppressedActorUris(viewer, now)}
             AND NOT ${domainSuspendedActorSql(boostedActor, viewer)}
         ) WHERE 1 = 1 ${where} ${order} LIMIT ${limit}`,
    ).all();
    return (results ?? []).flatMap((raw) => remoteBoostFromRow(raw) ?? []);
  });

// Module-init compile so Workers startup `new Function` installs fast paths before requests.
warmSchemas([RemoteBoostRowSchema]);
