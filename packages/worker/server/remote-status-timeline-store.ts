import { type RemoteStatus } from "@tstodon/domain";
import { type SQL, sql } from "drizzle-orm";
import type { Result } from "neverthrow";
import { suppressedActorUris } from "./block-mute-store";
import { nowIso } from "./clock";
import { okValues, type RepositoryError, runD1 } from "./d1";
import type { AccountStatusFilters, StatusCursor } from "./status-timeline-store";
import type { TagStatusFilters } from "./status-discovery-store";
import { idCursorFragment, type IdCursor } from "./id-cursor";
import { domainRestrictedActorSql, domainSuspendedActorSql } from "./domain-hidden-actors";
import {
  feedFollowSql,
  feedRepliesSql,
  type FollowedFeed,
  followedTagNoteIdsSql,
  mentionsBlockedOrMutedSql,
} from "./followed-feed";
import { parseRemoteStatusRow, remoteStatusFromRow } from "./remote-status-store";
import { d1PrepareTyped } from "./typed-sql";

/**
 * Remote direct notes that address the account, and those stored direct
 * that a later delivery made limited, newest first, leaving out
 * actors the account blocks or mutes or that block it, and domains it blocks
 * or the instance limits or suspends — the same ones remote timelines drop —
 * and notes whose mention a notification request holds.
 */
export const listRemoteDirectStatusesForAccount = async (
  db: D1Database,
  accountId: string,
  limit: number,
  maxId: string | undefined,
): Promise<Result<RemoteStatus[], RepositoryError>> =>
  runD1(async () => {
    const before = maxId ? sql`AND m.status_id < ${maxId}` : sql``;
    const suppressed = suppressedActorUris(accountId, nowIso());
    // Driven from the account's mentions in status id order, so a page reads
    // the notes that address it, not every one of theirs or every direct note.
    // A silent mention makes no conversation, as Mastodon's
    // `participants_from_status` reads `active_mentions`.
    const { results } = await d1PrepareTyped(
      db,
      sql`SELECT ${REMOTE_STATUS_SELECT} FROM remote_status_mentions m
         CROSS JOIN remote_statuses s ON s.id = m.status_id
         WHERE m.account_id = ${accountId} AND m.silent = 0
           AND (s.visibility = 'direct' OR s.limited_from_direct <> 0)
           AND s.actor_uri NOT IN ${suppressed}
           AND NOT ${domainRestrictedActorSql(sql`s.actor_uri`, accountId)}
           AND NOT EXISTS (
             SELECT 1 FROM withheld_conversation_statuses w
             WHERE w.account_id = m.account_id AND w.status_id = m.status_id
           )
           ${before}
         ORDER BY m.status_id DESC LIMIT ${limit}`,
    ).all();
    return okValues(
      (results ?? []).map((raw) =>
        parseRemoteStatusRow(raw).andThen((row) => remoteStatusFromRow(row)),
      ),
    );
  });

/**
 * Remote statuses on one of the account's followed feeds (home or a list): the
 * public, unlisted, and followers-only notes of actors it follows (accepted)
 * on that feed, newest first. Home also has their limited and direct notes
 * that address the account, as Mastodon's
 * `FanOutOnWriteService#deliver_to_mentioned_followers!` (a list has none),
 * whether or not a notification request holds the mention. A follow with `languages[]` keeps statuses in
 * those languages only (and ones without a language). Actors the account
 * blocks or mutes, domains it blocks, and suspended domains stay out; silenced
 * ones are still shown to followers, as in Mastodon. So do notes that mention
 * an account or actor it blocks or mutes, and replies the feed does not keep
 * ({@link feedRepliesSql}): on home, those to an account it does not follow.
 */
export const listFollowedRemoteStatuses = async (
  db: D1Database,
  accountId: string,
  feed: FollowedFeed,
  limit: number,
  cursor: StatusCursor = {},
): Promise<Result<RemoteStatus[], RepositoryError>> =>
  runD1(async () => {
    const { where, order } = idCursorFragment(cursor);
    const follows = feedFollowSql(feed);
    const replies = feedRepliesSql(feed, accountId);
    const now = nowIso();
    const mentions = mentionsBlockedOrMutedSql(accountId, now, { remote: sql`s.id` });
    const addressed =
      feed.kind === "Home"
        ? sql`OR (s.visibility IN ('limited', 'direct') AND EXISTS (
             SELECT 1 FROM remote_status_mentions m
             WHERE m.status_id = s.id AND m.account_id = f.account_id
           ))`
        : sql``;
    const { results } = await d1PrepareTyped(
      db,
      sql`SELECT ${REMOTE_STATUS_SELECT} FROM (
           SELECT s.* FROM remote_statuses s
           JOIN outbound_follows f
             ON f.actor_uri = s.actor_uri AND f.account_id = ${accountId} AND f.state = 'Accepted'
                ${follows}
           WHERE (s.visibility IN ('public', 'unlisted', 'private') ${addressed})
             ${replies}
             AND NOT (
               f.languages_json <> '[]'
               AND COALESCE(s.language, '') <> ''
               AND s.language NOT IN (SELECT value FROM json_each(f.languages_json))
             )
             AND s.actor_uri NOT IN ${suppressedActorUris(accountId, now)}
             AND NOT ${domainSuspendedActorSql(sql`s.actor_uri`, accountId)}
             AND NOT ${mentions}
         ) s WHERE 1 = 1 ${where} ${order} LIMIT ${limit}`,
    ).all();
    return okValues(
      (results ?? []).map((raw) =>
        parseRemoteStatusRow(raw).andThen((row) => remoteStatusFromRow(row)),
      ),
    );
  });

/**
 * The remote notes a followed hashtag brings to the account's home
 * ({@link followedTagNoteIdsSql}), newest first, as Mastodon's
 * `FeedManager#filter_from_tags?` keeps them: not from an actor it blocks or
 * mutes or that blocks it, nor from a domain it blocks or the instance limits
 * or suspends, nor one that mentions an account it blocks or mutes. An actor
 * it follows is kept, so a note {@link listFollowedRemoteStatuses} lists too
 * comes from both, and home keeps it once.
 */
export const listFollowedTagRemoteStatuses = async (
  db: D1Database,
  accountId: string,
  limit: number,
  cursor: StatusCursor = {},
  horizon: string | undefined = undefined,
): Promise<Result<RemoteStatus[], RepositoryError>> =>
  runD1(async () => {
    const { where, order } = idCursorFragment(cursor);
    const now = nowIso();
    const tagged = followedTagNoteIdsSql("Remote", accountId, now, cursor, horizon);
    const mentions = mentionsBlockedOrMutedSql(accountId, now, { remote: sql`s.id` });
    const { results } = await d1PrepareTyped(
      db,
      sql`SELECT ${REMOTE_STATUS_SELECT} FROM (
           SELECT s.* FROM remote_statuses s
           WHERE s.id IN ${tagged}
             AND s.actor_uri NOT IN ${suppressedActorUris(accountId, now)}
             AND NOT ${domainRestrictedActorSql(sql`s.actor_uri`, accountId)}
             AND NOT ${mentions}
         ) s WHERE 1 = 1 ${where} ${order} LIMIT ${limit}`,
    ).all();
    return okValues(
      (results ?? []).map((raw) =>
        parseRemoteStatusRow(raw).andThen((row) => remoteStatusFromRow(row)),
      ),
    );
  });

/**
 * A remote actor's cached notes on its profile, newest first, as the viewer
 * may see them: public and unlisted ones for everyone, followers-only ones
 * for its accepted followers, and, unless `exclude_direct`, any note that
 * mentions the viewer. `exclude_replies`, `only_media`, and `tagged` narrow
 * them as for a local account.
 */
export const listActorRemoteStatuses = async (
  db: D1Database,
  actorUri: string,
  viewerId: string | undefined,
  filters: AccountStatusFilters,
): Promise<Result<RemoteStatus[], RepositoryError>> =>
  runD1(async () => {
    const viewer = viewerId ?? "";
    const tagged = filters.tagged?.replace(/^#/, "").toLowerCase() ?? "";
    const { where, order } = idCursorFragment(filters.cursor);
    const { results } = await d1PrepareTyped(
      db,
      sql`SELECT ${REMOTE_STATUS_SELECT} FROM (
           SELECT s.* FROM remote_statuses s
           WHERE s.actor_uri = ${actorUri}
             AND (
               s.visibility IN ('public', 'unlisted')
               OR (s.visibility = 'private' AND EXISTS (
                 SELECT 1 FROM outbound_follows f
                 WHERE f.account_id = ${viewer} AND f.actor_uri = s.actor_uri AND f.state = 'Accepted'
               ))
               OR (${filters.excludeDirect ? 1 : 0} = 0 AND s.id IN (SELECT status_id FROM remote_status_mentions WHERE account_id = ${viewer}))
             )
             AND (${filters.excludeReplies ? 1 : 0} = 0 OR ${REMOTE_WITHOUT_REPLIES_SQL})
             AND (${filters.onlyMedia ? 1 : 0} = 0 OR s.media_json NOT IN ('[]', ''))
             AND (${tagged} = '' OR EXISTS (
               SELECT 1 FROM remote_status_tags t WHERE t.status_id = s.id AND t.tag = ${tagged}
             ))
             AND NOT ${domainSuspendedActorSql(sql`s.actor_uri`, viewer)}
         ) s WHERE 1 = 1 ${where} ${order} LIMIT ${filters.limit}`,
    ).all();
    return okValues(
      (results ?? []).map((raw) =>
        parseRemoteStatusRow(raw).andThen((row) => remoteStatusFromRow(row)),
      ),
    );
  });

/**
 * Mastodon's `Status.without_replies` for a remote note: no `inReplyTo`, or
 * a reply that answers its own author. A reply to a note not held answers no
 * one, so it stays out, as Mastodon's `reply` flag is set from `inReplyTo`.
 */
const REMOTE_WITHOUT_REPLIES_SQL = sql`(in_reply_to_uri IS NULL OR in_reply_to_actor_uri = actor_uri)`;

/**
 * Public remote statuses, newest id first, paged by the id cursor; `onlyId`
 * asks for one entry and `onlyMedia` keeps the ones with attachments. Replies
 * to someone else stay out (`PublicFeed#without_replies_scope`). Actors
 * the viewer blocks or mutes or that block the viewer, domains it blocks or the instance limits or
 * suspends (matched against both the account domain and the actor URI's
 * host; an instance rule also covers subdomains), and actors an admin
 * moderated stay out before the limit.
 */
export const listPublicRemoteStatuses = async (
  db: D1Database,
  viewerId: string | undefined,
  limit: number,
  cursor: IdCursor,
  onlyMedia: boolean,
): Promise<Result<RemoteStatus[], RepositoryError>> =>
  runD1(async () => {
    const viewer = viewerId ?? "";
    // One statement per cursor shape, so `onlyId` is a primary key lookup and
    // a page walks the `(visibility, id)` index without sorting every match.
    const { where, order } = idCursorFragment(cursor);
    const { results } = await d1PrepareTyped(
      db,
      sql`SELECT ${REMOTE_STATUS_SELECT} FROM remote_statuses s
         WHERE visibility = 'public'
           AND ${REMOTE_WITHOUT_REPLIES_SQL}
           AND (${onlyMedia ? 1 : 0} = 0 OR media_json NOT IN ('[]', ''))
           AND actor_uri NOT IN (
             SELECT target_actor_uri FROM blocks WHERE blocker_account_id = ${viewer}
             UNION
             SELECT actor_uri FROM remote_blocks WHERE account_id = ${viewer}
             UNION
             SELECT target_actor_uri FROM mutes
               WHERE account_id = ${viewer} AND (expires_at IS NULL OR expires_at > ${nowIso()})
           )
           AND NOT ${domainRestrictedActorSql(sql`s.actor_uri`, viewer)}
           ${where} ${order} LIMIT ${limit}`,
    ).all();
    return okValues(
      (results ?? []).map((raw) =>
        parseRemoteStatusRow(raw).andThen((row) => remoteStatusFromRow(row)),
      ),
    );
  });

export const REMOTE_STATUS_SELECT = sql`s.id, s.actor_uri, s.object_uri, s.url, s.content_html, s.spoiler_text,
       s.visibility, s.sensitive, s.language, s.published_at, s.edited_at, s.media_json, s.card_json, s.poll_json, s.quote_policy_json`;

/**
 * Public remote statuses on a tag timeline, by their indexed tags
 * (`remote_status_tags`), with the `any`/`all`/`none` constraints.
 */
export const listTagRemoteStatuses = async (
  db: D1Database,
  viewerId: string | undefined,
  tag: string,
  limit: number,
  cursor: StatusCursor = {},
  filters: TagStatusFilters = { any: [], all: [], none: [], onlyMedia: false },
): Promise<Result<RemoteStatus[], RepositoryError>> =>
  runD1(async () => {
    const viewer = viewerId ?? "";
    const conditions: SQL[] = [
      sql`t0.tag = ${tag.replace(/^#/, "").toLowerCase()}`,
      sql`s.visibility = 'public'`,
      sql`s.actor_uri NOT IN ${suppressedActorUris(viewer, nowIso())}`,
      sql`NOT ${domainRestrictedActorSql(sql`s.actor_uri`, viewer)}`,
    ];
    if (filters.any.length > 0) {
      const any = sql.join(
        filters.any.map((value) => sql`${value.toLowerCase()}`),
        sql`, `,
      );
      conditions.push(
        sql`EXISTS (SELECT 1 FROM remote_status_tags t WHERE t.status_id = s.id AND t.tag IN (${any}))`,
      );
    }
    for (const required of filters.all) {
      conditions.push(
        sql`EXISTS (SELECT 1 FROM remote_status_tags t WHERE t.status_id = s.id AND t.tag = ${required.toLowerCase()})`,
      );
    }
    for (const denied of filters.none) {
      conditions.push(
        sql`NOT EXISTS (SELECT 1 FROM remote_status_tags t WHERE t.status_id = s.id AND t.tag = ${denied.toLowerCase()})`,
      );
    }
    if (filters.onlyMedia) {
      conditions.push(sql`s.media_json NOT IN ('[]', '')`);
    }
    // Driven from the tag's index rows in status id order (CROSS JOIN fixes the
    // join order), so a page reads the tagged statuses, not every public one.
    const { where, order } = idCursorFragment(cursor, sql`t0.status_id`);
    const { results } = await d1PrepareTyped(
      db,
      sql`SELECT ${REMOTE_STATUS_SELECT} FROM remote_status_tags t0
         CROSS JOIN remote_statuses s ON s.id = t0.status_id
         WHERE ${sql.join(conditions, sql` AND `)} ${where} ${order} LIMIT ${limit}`,
    ).all();
    return okValues(
      (results ?? []).map((raw) =>
        parseRemoteStatusRow(raw).andThen((row) => remoteStatusFromRow(row)),
      ),
    );
  });

/**
 * Public remote statuses whose preview card was unfurled from `url` (the link
 * timeline), without the actors the viewer blocks or mutes and the domains it
 * blocks or the instance limits or suspends, all before the limit.
 */
export const listLinkRemoteStatuses = async (
  db: D1Database,
  viewerId: string | undefined,
  url: string,
  limit: number,
  cursor: StatusCursor = {},
): Promise<Result<RemoteStatus[], RepositoryError>> =>
  runD1(async () => {
    const viewer = viewerId ?? "";
    const { where, order } = idCursorFragment(cursor, sql`s.id`);
    const { results } = await d1PrepareTyped(
      db,
      sql`SELECT ${REMOTE_STATUS_SELECT} FROM remote_statuses s
         WHERE s.card_url = ${url} AND s.visibility = 'public'
           AND s.actor_uri NOT IN ${suppressedActorUris(viewer, nowIso())}
           AND NOT ${domainRestrictedActorSql(sql`s.actor_uri`, viewer)}
           ${where} ${order} LIMIT ${limit}`,
    ).all();
    return okValues(
      (results ?? []).map((raw) =>
        parseRemoteStatusRow(raw).andThen((row) => remoteStatusFromRow(row)),
      ),
    );
  });
