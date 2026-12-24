import { and, asc, eq, isNotNull, isNull, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { inJsonList, literal, qb, statement } from "../builder";
import * as t from "../schema";

export const countStatuses = statement<[]>(() =>
  qb.select({ count: sql`COUNT(*)`.as("count") }).from(t.statuses),
);

export const deleteLocalBoostsOfOwned = statement<[statusId: string, accountId: string]>(
  (statusId, accountId) =>
    qb
      .delete(t.statuses)
      .where(
        and(
          eq(t.statuses.kind, literal("LocalReblog")),
          eq(t.statuses.reblogOfId, statusId),
          sql`EXISTS (SELECT 1 FROM statuses WHERE id = ${statusId} AND account_id = ${accountId})`,
        ),
      )
      .returning({ id: t.statuses.id, account_id: t.statuses.accountId }),
);

export const deleteReblogOf = statement<
  [accountId: string, localStatusId: string | null, remoteStatusId: string | null]
>((accountId, localStatusId, remoteStatusId) =>
  qb
    .delete(t.statuses)
    .where(
      and(
        eq(t.statuses.accountId, accountId),
        eq(t.statuses.kind, literal("LocalReblog")),
        or(
          sql`${t.statuses.reblogOfId} = ${localStatusId}`,
          sql`${t.statuses.reblogOfRemoteId} = ${remoteStatusId}`,
        ),
      ),
    ),
);

export const deleteStatusOwned = statement<[id: string, accountId: string]>((id, accountId) =>
  qb
    .delete(t.statuses)
    .where(and(eq(t.statuses.id, id), eq(t.statuses.accountId, accountId)))
    .returning({ id: t.statuses.id }),
);

export const findLocalReblog = statement<
  [accountId: string, localStatusId: string | null, remoteStatusId: string | null]
>((accountId, localStatusId, remoteStatusId) =>
  qb
    .select({ id: t.statuses.id })
    .from(t.statuses)
    .where(
      and(
        eq(t.statuses.kind, literal("LocalReblog")),
        eq(t.statuses.accountId, accountId),
        or(
          sql`${t.statuses.reblogOfId} = ${localStatusId}`,
          sql`${t.statuses.reblogOfRemoteId} = ${remoteStatusId}`,
        ),
      ),
    )
    .limit(1),
);

export const findStatusById = statement<[id: string]>((id) =>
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
    .from(t.statuses)
    .where(eq(t.statuses.id, id)),
);

export const findStatusUpdatedAt = statement<[id: string]>((id) =>
  qb
    .select({ updated_at: t.statuses.updatedAt })
    .from(t.statuses)
    .where(eq(t.statuses.id, id))
    .limit(1),
);

/**
 * A reply to a local status answers the parent's author or, when the reply's
 * author wrote the parent and the parent is itself a reply, whom the parent
 * answers (Mastodon's `carried_over_reply_to_account_id`). A parent whose own
 * parent was deleted (`in_reply_to_id` set to NULL) is still a reply by the
 * account it stored, as Mastodon's `reply` flag stays.
 */
export const insertLocalNote = statement<
  [
    id: string,
    accountId: string,
    inReplyToId: string | null,
    text: string,
    contentHtml: string,
    visibility: string,
    sensitive: number,
    spoilerText: string,
    language: string | null,
    createdAt: string,
    updatedAt: string,
  ]
>(
  (
    id,
    accountId,
    inReplyToId,
    text,
    contentHtml,
    visibility,
    sensitive,
    spoilerText,
    language,
    createdAt,
    updatedAt,
  ) => sql`INSERT INTO ${t.statuses} (
  id, account_id, kind, in_reply_to_id, content_text, content_html, visibility, sensitive,
  spoiler_text, language, created_at, updated_at, in_reply_to_account_id, in_reply_to_actor_uri
) VALUES (
  ${id}, ${accountId}, 'LocalNote', ${inReplyToId}, ${text}, ${contentHtml}, ${visibility}, ${sensitive}, ${spoilerText}, ${language}, ${createdAt}, ${updatedAt},
  (SELECT CASE
     WHEN p.account_id = ${accountId} AND (p.in_reply_to_account_id IS NOT NULL OR p.in_reply_to_actor_uri IS NOT NULL
       OR p.in_reply_to_id IS NOT NULL OR p.in_reply_to_uri IS NOT NULL)
     THEN p.in_reply_to_account_id
     ELSE p.account_id
   END FROM ${t.statuses} p WHERE p.id = ${inReplyToId}),
  (SELECT CASE
     WHEN p.account_id = ${accountId} AND (p.in_reply_to_account_id IS NOT NULL OR p.in_reply_to_actor_uri IS NOT NULL
       OR p.in_reply_to_id IS NOT NULL OR p.in_reply_to_uri IS NOT NULL)
     THEN p.in_reply_to_actor_uri
   END FROM ${t.statuses} p WHERE p.id = ${inReplyToId})
)`,
);

export const insertLocalReblog = statement<
  [
    id: string,
    accountId: string,
    localStatusId: string | null,
    remoteStatusId: string | null,
    createdAt: string,
    updatedAt: string,
    visibility: string,
  ]
>((id, accountId, localStatusId, remoteStatusId, createdAt, updatedAt, visibility) =>
  qb.insert(t.statuses).values({
    id: id,
    accountId: accountId,
    kind: "LocalReblog",
    reblogOfId: localStatusId,
    reblogOfRemoteId: remoteStatusId,
    contentText: "",
    contentHtml: "",
    visibility: visibility,
    sensitive: 0,
    spoilerText: "",
    createdAt: createdAt,
    updatedAt: updatedAt,
  }),
);

/**
 * The inboxes of the accepted remote followers of the local accounts that
 * boost the status (a local one by `$1`, a remote one by `$2`).
 */
export const listLocalBoosterFollowerInboxes = statement<
  [localStatusId: string | null, remoteStatusId: string | null]
>((localStatusId, remoteStatusId) =>
  qb
    .selectDistinct({
      inbox_uri: t.remoteActors.inboxUri,
      shared_inbox_uri: t.remoteActors.sharedInboxUri,
    })
    .from(t.statuses)
    .innerJoin(
      t.remoteFollows,
      and(
        eq(t.remoteFollows.targetAccountId, t.statuses.accountId),
        eq(t.remoteFollows.followKind, literal("Accepted")),
      ),
    )
    .innerJoin(t.remoteActors, eq(t.remoteActors.actorUri, t.remoteFollows.remoteActorUri))
    .where(
      and(
        eq(t.statuses.kind, literal("LocalReblog")),
        or(
          sql`${t.statuses.reblogOfId} = ${localStatusId}`,
          sql`${t.statuses.reblogOfRemoteId} = ${remoteStatusId}`,
        ),
      ),
    ),
);

export const listLocalBoostsOfRemoteActor = statement<[actorUri: string]>((actorUri) =>
  qb
    .select({ id: t.statuses.id, account_id: t.statuses.accountId })
    .from(t.statuses)
    .innerJoin(t.remoteStatuses, eq(t.remoteStatuses.id, t.statuses.reblogOfRemoteId))
    .where(
      and(eq(t.remoteStatuses.actorUri, actorUri), eq(t.statuses.kind, literal("LocalReblog"))),
    ),
);

export const listLocalBoostsOfRemoteObject = statement<[objectUri: string, actorUri: string]>(
  (objectUri, actorUri) =>
    qb
      .select({ id: t.statuses.id, account_id: t.statuses.accountId })
      .from(t.statuses)
      .innerJoin(t.remoteStatuses, eq(t.remoteStatuses.id, t.statuses.reblogOfRemoteId))
      .where(
        and(
          eq(t.remoteStatuses.objectUri, objectUri),
          eq(t.remoteStatuses.actorUri, actorUri),
          eq(t.statuses.kind, literal("LocalReblog")),
        ),
      ),
);

export const listLocalThreadAncestors = statement<[id: string, maxSteps: number]>(
  (id, maxSteps) => sql`WITH RECURSIVE chain(id, in_reply_to_id, kind, depth) AS (
  SELECT s.id, s.in_reply_to_id, s.kind, 0 FROM ${t.statuses} s WHERE s.id = ${id}
  UNION ALL
  SELECT p.id, p.in_reply_to_id, p.kind, chain.depth + 1
  FROM chain JOIN ${t.statuses} p ON p.id = chain.in_reply_to_id
  WHERE chain.kind = 'LocalNote' AND chain.depth < ${maxSteps}
)
SELECT s.id, s.account_id, s.kind, s.reblog_of_id, s.reblog_of_remote_id, s.in_reply_to_id, s.content_text, COALESCE(s.content_html, '') AS content_html, s.visibility, s.sensitive, COALESCE(s.spoiler_text, '') AS spoiler_text, s.language, s.created_at, s.updated_at, s.poll_id, s.in_reply_to_uri, chain.depth
FROM chain JOIN ${t.statuses} s ON s.id = chain.id
ORDER BY chain.depth`,
);

/**
 * Up to `limit` public and unlisted replies to the local note `statusId` (at
 * `noteUri`) by accounts other than its author `authorId`, after `afterId`
 * ('' for the first page), in one id order whether local (with `username`)
 * or cached from another server (with `object_uri`), as Mastodon's
 * `only_other_accounts` page. Leaves out suspended accounts and the actors of
 * the servers the instance suspends (a suspension of a domain covers its
 * subdomains).
 */
export const listOtherNoteReplies = statement<
  [statusId: string, authorId: string, noteUri: string, afterId: string, limit: number]
>(
  (statusId, authorId, noteUri, afterId, limit) => sql`SELECT id, username, object_uri
FROM (
  SELECT s.id, a.username, NULL AS object_uri
  FROM ${t.statuses} s
  JOIN ${t.accounts} a ON a.id = s.account_id
  WHERE s.in_reply_to_id = ${statusId} AND s.kind = 'LocalNote'
    AND s.visibility IN ('public', 'unlisted')
    AND s.id > ${afterId}
    AND s.account_id <> ${authorId}
    AND s.account_id NOT IN (SELECT account_id FROM ${t.accountModeration} WHERE moderation = 'Suspended')
  ORDER BY s.id
  LIMIT ${limit}
)
UNION ALL
SELECT id, username, object_uri
FROM (
  SELECT r.id, NULL AS username, r.object_uri
  FROM ${t.remoteStatuses} r
  WHERE r.in_reply_to_uri = ${noteUri}
    AND r.visibility IN ('public', 'unlisted')
    AND r.id > ${afterId}
    AND r.actor_uri NOT IN (
      SELECT actor_uri FROM ${t.remoteActorModeration} WHERE moderation = 'Suspended'
    )
    AND NOT EXISTS (
      SELECT 1 FROM ${t.remoteActorRules} x
      WHERE x.actor_uri = r.actor_uri AND x.severity = 'suspend'
    )
  ORDER BY r.id
  LIMIT ${limit}
)
ORDER BY id
LIMIT ${limit}`,
);

/**
 * The inboxes of the remote actors that voted on or boosted a public or
 * unlisted local status's poll, as Mastodon's `StatusReachFinder`. A
 * followers-only or direct poll reaches only its addressing: its legitimate
 * voters are followers or mentioned, and a voter who lost that access, or
 * voted before an edit narrowed the audience, must not hear it. Leaves out
 * the actors an admin suspended and those the author blocks.
 */
export const listPollInteractorInboxes = statement<[statusId: string]>(
  (statusId) => sql`SELECT DISTINCT COALESCE(a.shared_inbox_uri, a.inbox_uri) AS inbox_uri
FROM ${t.statuses} s
JOIN (
  SELECT p.status_id, v.actor_uri
  FROM ${t.remotePollVotes} v
  JOIN ${t.polls} p ON p.id = v.poll_id
  WHERE p.status_id = ${statusId}
  UNION
  SELECT r.status_id, r.remote_actor_uri AS actor_uri
  FROM ${t.remoteAnnounces} r
  WHERE r.status_id = ${statusId}
) i ON i.status_id = s.id
JOIN ${t.remoteActors} a ON a.actor_uri = i.actor_uri
WHERE s.id = ${statusId}
  AND s.visibility IN ('public', 'unlisted')
  AND i.actor_uri NOT IN (SELECT actor_uri FROM ${t.remoteActorModeration} WHERE moderation = 'Suspended')
  AND i.actor_uri NOT IN (SELECT target_actor_uri FROM ${t.blocks} WHERE blocker_account_id = s.account_id)`,
);

/**
 * For each local note in the JSON array `noteIdsJson`, up to `limit` of its
 * author's own public and unlisted replies after `afterId` ('' for none),
 * oldest first, as Mastodon's `Status#self_replies`.
 */
export const listSelfNoteRepliesJson = statement<
  [noteIdsJson: string, afterId: string, limit: number]
>((noteIdsJson, afterId, limit) => {
  const p = alias(t.statuses, "p");
  const s = alias(t.statuses, "s");
  return qb
    .select({ note_id: sql`${p.id}`.as("note_id"), id: s.id })
    .from(p)
    .innerJoin(
      s,
      sql`${s.id} IN (
  SELECT r.id
  FROM statuses r
  WHERE r.in_reply_to_id = ${p.id} AND r.account_id = ${p.accountId}
    AND r.kind = 'LocalNote'
    AND r.visibility IN ('public', 'unlisted')
    AND r.id > ${afterId}
  ORDER BY r.id
  LIMIT ${limit}
)`,
    )
    .where(inJsonList(p.id, noteIdsJson))
    .orderBy(asc(p.id), asc(s.id));
});

export const listStatusCards = statement<[idsJson: string]>((idsJson) =>
  qb
    .select({ id: t.statuses.id, card_json: t.statuses.cardJson })
    .from(t.statuses)
    .where(and(isNotNull(t.statuses.cardJson), inJsonList(t.statuses.id, idsJson))),
);

export const listStatusReplyAncestorLinks = statement<[idsJson: string, maxDepth: number]>(
  (idsJson, maxDepth) => sql`WITH RECURSIVE reach(id, in_reply_to_id, depth) AS (
  SELECT s.id, s.in_reply_to_id, 1 FROM ${t.statuses} s WHERE s.id IN (SELECT value FROM json_each(${idsJson}))
  UNION
  SELECT p.id, p.in_reply_to_id, reach.depth + 1
  FROM reach JOIN ${t.statuses} p ON p.id = reach.in_reply_to_id
  WHERE reach.depth < ${maxDepth}
)
SELECT DISTINCT id, in_reply_to_id FROM reach`,
);

/**
 * The replies among the local statuses `idsJson` names: the remote parent's
 * URI, if the parent is remote, and whom each answers. A reply whose parent
 * was deleted (`in_reply_to_id` set to NULL) keeps the account it stored.
 */
export const listStatusReplyLinks = statement<[idsJson: string]>((idsJson) =>
  qb
    .select({
      id: t.statuses.id,
      in_reply_to_uri: t.statuses.inReplyToUri,
      in_reply_to_account_id: t.statuses.inReplyToAccountId,
      in_reply_to_actor_uri: t.statuses.inReplyToActorUri,
    })
    .from(t.statuses)
    .where(
      and(
        inJsonList(t.statuses.id, idsJson),
        or(
          isNotNull(t.statuses.inReplyToId),
          isNotNull(t.statuses.inReplyToUri),
          isNotNull(t.statuses.inReplyToAccountId),
          isNotNull(t.statuses.inReplyToActorUri),
        ),
      ),
    ),
);

export const listStatusReplyUris = statement<[idsJson: string]>((idsJson) =>
  qb
    .select({ id: t.statuses.id, in_reply_to_uri: t.statuses.inReplyToUri })
    .from(t.statuses)
    .where(and(inJsonList(t.statuses.id, idsJson), isNotNull(t.statuses.inReplyToUri))),
);

/**
 * The queue pops the deepest row first, the lowest id among equals: Mastodon's
 * `ORDER BY path` pre-order, children by id, with no path to build. Rows come
 * out in the order they leave the queue, and LIMIT stops the walk there.
 * `self_reply` is Mastodon's `in_reply_to_account_id == account_id`, read
 * from the account the reply stored when it was linked.
 */
export const listThreadDescendantIds = statement<
  [startKind: string, startId: string, actorUrlPrefix: string, maxDepth: number, maxRows: number]
>(
  (
    startKind,
    startId,
    actorUrlPrefix,
    maxDepth,
    maxRows,
  ) => sql`WITH RECURSIVE tree(kind, id, uri, depth, self_reply) AS (
  SELECT 'Local', s.id, ${actorUrlPrefix} || a.username || '/statuses/' || s.id, 0, 0
  FROM ${t.statuses} s LEFT JOIN ${t.accounts} a ON a.id = s.account_id
  WHERE ${startKind} = 'Local' AND s.id = ${startId}
  UNION ALL
  SELECT 'Remote', rs.id, rs.object_uri, 0, 0
  FROM ${t.remoteStatuses} rs
  WHERE ${startKind} = 'Remote' AND rs.id = ${startId}
  UNION ALL
  SELECT 'Local', s.id, ${actorUrlPrefix} || a.username || '/statuses/' || s.id, t.depth + 1,
    coalesce(s.in_reply_to_account_id = s.account_id, 0)
  FROM tree t
  JOIN ${t.statuses} s ON s.in_reply_to_id = t.id AND s.kind = 'LocalNote'
  LEFT JOIN ${t.accounts} a ON a.id = s.account_id
  WHERE t.kind = 'Local' AND t.depth < ${maxDepth} AND s.id != ${startId}
  UNION ALL
  SELECT 'Local', s.id, ${actorUrlPrefix} || a.username || '/statuses/' || s.id, t.depth + 1,
    coalesce(s.in_reply_to_account_id = s.account_id, 0)
  FROM tree t
  JOIN ${t.statuses} s ON s.in_reply_to_uri = t.uri AND s.kind = 'LocalNote'
  LEFT JOIN ${t.accounts} a ON a.id = s.account_id
  WHERE t.kind = 'Remote' AND t.depth < ${maxDepth} AND s.id != ${startId}
  UNION ALL
  SELECT 'Remote', rs.id, rs.object_uri, t.depth + 1,
    coalesce(rs.in_reply_to_actor_uri = rs.actor_uri, 0)
  FROM tree t
  JOIN ${t.remoteStatuses} rs ON rs.in_reply_to_uri = t.uri
  WHERE t.depth < ${maxDepth} AND rs.id != ${startId}
  ORDER BY 4 DESC, 2 ASC
  LIMIT ${maxRows}
)
SELECT kind, id, self_reply
FROM tree
WHERE depth > 0`,
);

export const resolveDirectConversationRoots = statement<[idsJson: string, maxSteps: number]>(
  (
    idsJson,
    maxSteps,
  ) => sql`WITH RECURSIVE chain(start_id, start_direct, id, in_reply_to_id, in_reply_to_uri, direct, depth) AS (
  SELECT s.id, s.kind = 'LocalNote' AND s.visibility = 'direct', s.id, s.in_reply_to_id, s.in_reply_to_uri,
         s.kind = 'LocalNote' AND s.visibility = 'direct', 0
  FROM ${t.statuses} s WHERE s.id IN (SELECT value FROM json_each(${idsJson}))
  UNION ALL
  SELECT chain.start_id, chain.start_direct, p.id, p.in_reply_to_id, p.in_reply_to_uri, 1, chain.depth + 1
  FROM chain JOIN ${t.statuses} p ON p.id = chain.in_reply_to_id
  WHERE chain.direct = 1 AND chain.depth < ${maxSteps} AND p.kind = 'LocalNote' AND p.visibility = 'direct'
)
SELECT start_id, start_direct, id AS root_id, in_reply_to_uri AS root_in_reply_to_uri, MAX(depth) AS depth
FROM chain GROUP BY start_id`,
);

/**
 * A local reply to a remote status answers that status's author.
 */
export const setStatusReplyUri = statement<
  [statusId: string, inReplyToUri: string, parentActorUri: string]
>((statusId, inReplyToUri, parentActorUri) =>
  qb
    .update(t.statuses)
    .set({
      inReplyToUri: sql`${inReplyToUri}`,
      inReplyToAccountId: null,
      inReplyToActorUri: sql`${parentActorUri}`,
    })
    .where(eq(t.statuses.id, statusId)),
);

export const updateLocalNote = statement<
  [
    id: string,
    contentText: string,
    contentHtml: string,
    visibility: string,
    sensitive: number,
    spoilerText: string,
    language: string | null,
    updatedAt: string,
    accountId: string,
  ]
>(
  (
    id,
    contentText,
    contentHtml,
    visibility,
    sensitive,
    spoilerText,
    language,
    updatedAt,
    accountId,
  ) =>
    qb
      .update(t.statuses)
      .set({
        contentText: sql`${contentText}`,
        contentHtml: sql`${contentHtml}`,
        visibility: sql`${visibility}`,
        sensitive: sql`${sensitive}`,
        spoilerText: sql`${spoilerText}`,
        language: sql`${language}`,
        updatedAt: sql`${updatedAt}`,
      })
      .where(and(eq(t.statuses.id, id), eq(t.statuses.accountId, accountId)))
      .returning({ id: t.statuses.id }),
);

export const updateStatusCard = statement<
  [id: string, cardJson: string, cardUrl: string, onlyIfMissing: number]
>((id, cardJson, cardUrl, onlyIfMissing) =>
  qb
    .update(t.statuses)
    .set({ cardJson: sql`${cardJson}`, cardUrl: sql`${cardUrl}` })
    .where(
      and(
        eq(t.statuses.id, id),
        or(
          sql`${onlyIfMissing} = 0`,
          isNull(t.statuses.cardJson),
          sql`${t.statuses.cardUrl} IS NOT ${cardUrl}`,
        ),
      ),
    )
    .returning({ id: t.statuses.id }),
);

export const updateStatusPollId = statement<[pollId: string, statusId: string]>(
  (pollId, statusId) =>
    qb
      .update(t.statuses)
      .set({ pollId: sql`${pollId}` })
      .where(eq(t.statuses.id, statusId)),
);

/**
 * What decides whether a viewer may see a local status, besides the status:
 * its author's moderation, and whether the author blocks the viewer.
 */
export const findStatusAuthorAccess = statement<[statusId: string, viewerId: string]>(
  (statusId, viewerId) => sql`SELECT s.account_id, m.moderation,
  EXISTS (SELECT 1 FROM blocks b
    WHERE b.target_account_id = ${viewerId} AND b.blocker_account_id = s.account_id) AS blocks_viewer
FROM ${t.statuses} s
JOIN ${t.accounts} a ON a.id = s.account_id
LEFT JOIN ${t.accountModeration} m ON m.account_id = s.account_id
WHERE s.id = ${statusId}`,
);
