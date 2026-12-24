import { type SQL, sql } from "drizzle-orm";
import type { LocalStatus as LocalStatusValue } from "@tstodon/domain";
import { ok, type Result } from "neverthrow";
import { z } from "zod";
import { nowIso } from "./clock";
import { parseRows, type RepositoryError, runD1 } from "./d1";
import { suppressedAccountIds } from "./block-mute-store";
import {
  exclusiveListMemberAccounts,
  FEED_SUSPENDED_AUTHORS_SQL,
  feedLanguagesSql,
  feedLocalMentionsSql,
  feedLocalReblogsSql,
  feedLocalRepliesSql,
  followedTagHorizonSql,
  followedTagNoteIdsSql,
  reblogOfShownAuthorSql,
} from "./followed-feed";
import {
  type IdCursor,
  idCursorBounds,
  idCursorFragment,
  newestFirst,
  readPageInWindows,
} from "./id-cursor";
import { hydrateStatusRows, STATUS_PAGE_SELECT } from "./status-store";
import { d1PrepareTyped } from "./typed-sql";

/** Authors silenced or suspended by an admin are hidden from public surfaces. */
export const MODERATED_ACCOUNTS_SQL = sql`AND account_id NOT IN (SELECT account_id FROM account_moderation)`;

/**
 * Mastodon's `Account.searchable` also drops unapproved local accounts, so
 * trends (unlike the public timeline) skip pending ones. The directory and
 * account search carry the same rule in their own SQL.
 */
export const SEARCHABLE_ACCOUNTS_SQL = sql`AND account_id NOT IN (SELECT account_id FROM account_flags WHERE pending <> 0)`;

export type StatusCursor = IdCursor;

export const cursorFragment = idCursorFragment;

/**
 * Mastodon's `Status.without_replies`: a status that is no reply, or a reply
 * that answers its own author (`in_reply_to_account_id = account_id`). A
 * reply keeps whom it answers after its parent is deleted, as Mastodon's
 * `reply` flag stays.
 */
const WITHOUT_REPLIES_SQL = sql`(in_reply_to_account_id = account_id OR (
  in_reply_to_id IS NULL AND in_reply_to_uri IS NULL
  AND in_reply_to_account_id IS NULL AND in_reply_to_actor_uri IS NULL))`;

/** Media-only timelines keep statuses with an attachment, as `only_media` asks. */
export const WITH_MEDIA_SQL = sql`AND id IN (SELECT status_id FROM media_attachments WHERE status_id IS NOT NULL)`;

/**
 * Public local notes, without the authors `viewerId` must not see. Boosts and
 * replies to someone else stay off, as Mastodon's `PublicFeed` is
 * `without_reblogs` and `without_replies`.
 */
export const listPublicStatuses = async (
  db: D1Database,
  viewerId: string | undefined,
  limit: number,
  cursor: StatusCursor = {},
  onlyMedia = false,
): Promise<Result<LocalStatusValue[], RepositoryError>> =>
  runD1(async () => {
    const { where, order } = cursorFragment(cursor);
    const media = onlyMedia ? WITH_MEDIA_SQL : sql``;
    const { results } = await d1PrepareTyped(
      db,
      sql`SELECT ${STATUS_PAGE_SELECT} FROM statuses WHERE kind = 'LocalNote' AND visibility = 'public'
         AND ${WITHOUT_REPLIES_SQL} ${MODERATED_ACCOUNTS_SQL}
         AND account_id NOT IN ${suppressedAccountIds(viewerId ?? "", nowIso())} ${media} ${where} ${order} LIMIT ${limit}`,
    ).all();
    return hydrateStatusRows(db, results ?? []);
  });

/**
 * The page's horizon over the viewer's followed hashtags
 * ({@link followedTagHorizonSql}): `undefined` when the hashtags are read to
 * their end, and for a single entry (`onlyId`).
 */
export const findFollowedTagHorizon = async (
  db: D1Database,
  viewerId: string,
  cursor: StatusCursor,
  limit: number,
): Promise<Result<string | undefined, RepositoryError>> => {
  if ((cursor.onlyId ?? "").length > 0) {
    return ok(undefined);
  }
  return runD1(async () => {
    const row = await d1PrepareTyped(db, followedTagHorizonSql(viewerId, cursor, limit)).first();
    const [parsed] = parseRows(HorizonRow, row === null ? [] : [row]);
    return parsed?.horizon ?? undefined;
  });
};

const HorizonRow = z.object({ horizon: z.string().nullable() });

/** The viewer's home page of local statuses, read in windows ({@link readPageInWindows}). */
export const listHomeStatuses = async (
  db: D1Database,
  accountId: string,
  limit: number,
  cursor: StatusCursor = {},
  horizon: string | undefined = undefined,
): Promise<Result<LocalStatusValue[], RepositoryError>> =>
  runD1(async () => {
    const now = nowIso();
    const rows = await readPageInWindows(cursor, limit, (size, window) =>
      homeStatusRows(db, accountId, size, window, horizon, now),
    );
    return hydrateStatusRows(db, rows);
  });

/** The rows of a home page within `cursor`. */
const homeStatusRows = async (
  db: D1Database,
  accountId: string,
  limit: number,
  cursor: StatusCursor,
  horizon: string | undefined,
  now: string,
): Promise<unknown[]> => {
  const suppressed = sql`AND account_id NOT IN ${suppressedAccountIds(accountId, now)}
       ${FEED_SUSPENDED_AUTHORS_SQL}`;
  const { where, order } = cursorFragment(cursor);
  const reblogs = feedLocalReblogsSql(accountId, now);
  const mentions = feedLocalMentionsSql(accountId, now);
  const tagged = followedTagNoteIdsSql("Local", accountId, now, cursor, horizon);
  const replies = feedLocalRepliesSql({ kind: "Home" }, accountId);
  // The viewer's own statuses always (`deliver_to_self!`). A followed
  // author's as `filter_from_home` keeps them: a direct or limited note only when it
  // mentions the viewer (`deliver_to_mentioned_followers!`), a reply only to
  // whom it keeps one, none from a member of an exclusive list, and the
  // follow's languages. A followed hashtag's public notes as
  // `filter_from_tags?`, which has none of those rules.
  // The page's ids are picked first: that sorts every candidate of the
  // window, and only the page's rows are to read their media.
  const statement = sql`SELECT ${STATUS_PAGE_SELECT} FROM statuses WHERE id IN (
       SELECT id FROM statuses
       WHERE (account_id = ${accountId} OR (account_id IN (
         SELECT target_account_id FROM follows WHERE follower_account_id = ${accountId} AND kind = 'Accepted'
       ) AND (visibility NOT IN ('direct', 'limited') OR EXISTS (
         SELECT 1 FROM status_mentions m WHERE m.status_id = statuses.id AND m.account_id = ${accountId}
       )) ${replies}
         AND account_id NOT IN ${exclusiveListMemberAccounts(accountId)}
         ${feedLanguagesSql(accountId)}) OR id IN ${tagged})
       ${suppressed}
       ${reblogs}
       ${mentions}
       ${where} ${order} LIMIT ${limit}) ${order}`;
  const { results } = await d1PrepareTyped(db, statement).all();
  return results ?? [];
};

export type AccountStatusFilters = Readonly<{
  limit: number;
  cursor?: StatusCursor;
  excludeReplies: boolean;
  excludeReblogs: boolean;
  excludeDirect: boolean;
  onlyMedia: boolean;
  tagged?: string | undefined;
  /** Only the account's pins, newest pin first (`pinned_scope`). */
  pinned?: boolean | undefined;
}>;

/**
 * An account's statuses as `viewerId` may see them, kept in SQL (Mastodon's
 * `AccountStatusesFilter`) so a page holds `limit` visible statuses: the
 * author sees all; an account the author blocks sees none; anyone else sees
 * public and unlisted ones, followers-only ones when following, and, unless
 * `excludeDirect`, the ones that mention them; and only the boosts of authors
 * they see (`filtered_reblogs_scope`). `excludeReplies` keeps the replies
 * that answer the author (`no_replies_scope`).
 */
export const listAccountStatusesFiltered = async (
  db: D1Database,
  accountId: string,
  viewerId: string | undefined,
  filters: AccountStatusFilters,
): Promise<Result<LocalStatusValue[], RepositoryError>> =>
  runD1(async () => {
    const tagged = filters.tagged?.replace(/^#/, "") ?? "";
    const viewer = viewerId ?? "";
    const { where, order } = cursorFragment(filters.cursor);
    // Pins drive the read from their own index, so a page does not walk every
    // status of the account. Mastodon's `pinned_statuses` orders by pin time,
    // and `to_a_paginated_by_id` by id within it, or by id alone for a
    // `min_id` page.
    const source =
      filters.pinned === true
        ? {
            from: sql`(SELECT s.*, p.created_at AS pinned_at FROM status_pins p
              CROSS JOIN statuses s ON s.id = p.status_id
              WHERE p.account_id = ${accountId}) AS statuses`,
            order: idCursorBounds(filters.cursor).ascending
              ? order
              : sql`ORDER BY pinned_at DESC, id DESC`,
          }
        : { from: sql`statuses`, order };
    const reblogs = reblogOfShownAuthorSql(viewer, nowIso());
    // The viewer and author are bound rather than read off each row, so SQLite
    // checks the block and follow once.
    const statement = sql`SELECT ${STATUS_PAGE_SELECT} FROM ${source.from}
         WHERE account_id = ${accountId}
           AND (account_id = ${viewer} OR (
             NOT EXISTS (
               SELECT 1 FROM blocks WHERE blocker_account_id = ${accountId} AND target_account_id = ${viewer}
             )
             AND (
               visibility IN ('public', 'unlisted')
               OR (visibility = 'private' AND EXISTS (
                 SELECT 1 FROM follows
                 WHERE follower_account_id = ${viewer} AND target_account_id = ${accountId} AND kind = 'Accepted'
               ))
               OR (${filters.excludeDirect ? 1 : 0} = 0 AND id IN (SELECT status_id FROM status_mentions WHERE account_id = ${viewer}))
             )
           ))
           AND (kind <> 'LocalReblog' OR ${viewer} = '' OR account_id = ${viewer} OR (${reblogs}))
           AND (${filters.excludeReplies ? 1 : 0} = 0 OR ${WITHOUT_REPLIES_SQL})
           AND (${filters.excludeReblogs ? 1 : 0} = 0 OR kind <> 'LocalReblog')
           AND (${filters.excludeDirect ? 1 : 0} = 0 OR visibility NOT IN ('direct', 'limited'))
           AND (${filters.onlyMedia ? 1 : 0} = 0 OR id IN (SELECT status_id FROM media_attachments WHERE status_id IS NOT NULL))
           AND (${tagged} = '' OR id IN (SELECT status_id FROM local_status_tags WHERE tag = ${tagged}))
           ${where} ${source.order} LIMIT ${filters.limit}`;
    const { results } = await d1PrepareTyped(db, statement).all();
    return newestFirst(filters.cursor ?? {}, await hydrateStatusRows(db, results ?? []));
  });

/**
 * Mastodon's `StatusFilter` on a local author, for a statement over
 * `statuses`: a suspended author's status is left out, and a silenced
 * author's unless the viewer is that author or follows it (accepted). Each
 * row seeks its author's moderation, and a silenced one the follow, by key.
 * `viewerId` is `''` when anonymous.
 */
export const silencedUnfollowedOrSuspendedSql = (viewerId: string): SQL => sql`AND NOT EXISTS (
  SELECT 1 FROM account_moderation AS m
  WHERE m.account_id = statuses.account_id
    AND (
      m.moderation = 'Suspended'
      OR (
        m.account_id <> ${viewerId}
        AND NOT EXISTS (
          SELECT 1 FROM follows AS f
          WHERE f.follower_account_id = ${viewerId} AND f.target_account_id = m.account_id
            AND f.kind = 'Accepted'
        )
      )
    )
)`;
