import { and, asc, desc, eq, gt, isNotNull, isNull, lt, lte, or, sql } from "drizzle-orm";
import { inJsonList, literal, qb, statement } from "../builder";
import * as t from "../schema";

/**
 * Record that the end of a remote poll a local account voted on is queued for
 * `at`, unless it already is.
 */
export const claimRemotePollEnd = statement<
  [at: string, statusId: string, unlessAt: string, votedStatusId: string]
>((at, statusId, unlessAt, votedStatusId) =>
  qb
    .update(t.remoteStatuses)
    .set({ pollEndQueuedAt: sql`${at}` })
    .where(
      and(
        eq(t.remoteStatuses.id, statusId),
        sql`${t.remoteStatuses.pollEndQueuedAt} IS NOT ${unlessAt}`,
        sql`EXISTS (SELECT 1 FROM remote_poll_own_votes v WHERE v.status_id = ${votedStatusId})`,
      ),
    )
    .returning({ id: t.remoteStatuses.id }),
);

/**
 * Mastodon's `Poll#possibly_stale?`: never fetched, or fetched before
 * `fetchedBefore` (a minute ago) and before the poll ends. Only from the
 * `previousFetchedAt` that was read, so a refresh that fails can put it back.
 */
export const claimRemotePollRefresh = statement<
  [fetchedAt: string, statusId: string, fetchedBefore: string, previousFetchedAt: string | null]
>((fetchedAt, statusId, fetchedBefore, previousFetchedAt) =>
  qb
    .update(t.remoteStatuses)
    .set({ pollFetchedAt: sql`${fetchedAt}` })
    .where(
      and(
        eq(t.remoteStatuses.id, statusId),
        isNotNull(t.remoteStatuses.pollJson),
        sql`${t.remoteStatuses.pollFetchedAt} IS ${previousFetchedAt}`,
        or(
          isNull(t.remoteStatuses.pollFetchedAt),
          and(
            lt(t.remoteStatuses.pollFetchedAt, fetchedBefore),
            or(
              sql`json_extract(${t.remoteStatuses.pollJson}, '$.ends.at') IS NULL`,
              sql`${t.remoteStatuses.pollFetchedAt} < json_extract(${t.remoteStatuses.pollJson}, '$.ends.at')`,
            ),
          ),
        ),
      ),
    )
    .returning({ id: t.remoteStatuses.id }),
);

export const claimRemoteStatusThreadBackfill = statement<
  [claimedAt: string, statusId: string, staleBefore: string]
>((claimedAt, statusId, staleBefore) =>
  qb
    .update(t.remoteStatuses)
    .set({ contextFetchedAt: sql`${claimedAt}` })
    .where(
      and(
        eq(t.remoteStatuses.id, statusId),
        or(
          isNull(t.remoteStatuses.contextFetchedAt),
          lt(t.remoteStatuses.contextFetchedAt, staleBefore),
        ),
      ),
    )
    .returning({ id: t.remoteStatuses.id }),
);

/**
 * Claim the one thread job of a cached remote reply whose parent is not
 * cached, unless a claim taken since `staleBefore` holds it; the parent's URI
 * when this claim took it.
 */
export const claimRemoteStatusThreadResolve = statement<
  [claimedAt: string, statusId: string, staleBefore: string]
>((claimedAt, statusId, staleBefore) =>
  qb
    .update(t.remoteStatuses)
    .set({ threadResolveQueuedAt: sql`${claimedAt}` })
    .where(
      and(
        eq(t.remoteStatuses.id, statusId),
        or(
          isNull(t.remoteStatuses.threadResolveQueuedAt),
          lt(t.remoteStatuses.threadResolveQueuedAt, staleBefore),
        ),
        isNotNull(t.remoteStatuses.inReplyToUri),
        sql`NOT EXISTS (
    SELECT 1 FROM remote_statuses AS parent WHERE parent.object_uri = remote_statuses.in_reply_to_uri
  )`,
      ),
    )
    .returning({ in_reply_to_uri: t.remoteStatuses.inReplyToUri }),
);

export const clearRemoteMediaForDomain = statement<
  [hostKeyFrom: string, hostKeyTo: string, now: string]
>(
  (
    hostKeyFrom,
    hostKeyTo,
    now,
  ) => sql`UPDATE ${t.remoteStatuses} SET media_json = '[]', updated_at = ${now}
-- The actors on the domain or a subdomain of it (\`hostKeyRange\`), by their
-- account domain or the host of their URI, as \`by_domain_and_subdomains\`.
WHERE actor_uri IN (
  SELECT actor_uri FROM ${t.remoteActors} WHERE host_key >= ${hostKeyFrom} AND host_key < ${hostKeyTo}
  UNION
  SELECT actor_uri FROM ${t.remoteActors} WHERE uri_host_key >= ${hostKeyFrom} AND uri_host_key < ${hostKeyTo}
)`,
);

export const deleteRemoteStatusByObjectUri = statement<[objectUri: string, actorUri: string]>(
  (objectUri, actorUri) =>
    qb
      .delete(t.remoteStatuses)
      .where(
        and(eq(t.remoteStatuses.objectUri, objectUri), eq(t.remoteStatuses.actorUri, actorUri)),
      )
      .returning({ id: t.remoteStatuses.id, visibility: t.remoteStatuses.visibility }),
);

export const findRemotePollEndQueued = statement<[statusId: string]>((statusId) =>
  qb
    .select({ end_queued_at: sql`${t.remoteStatuses.pollEndQueuedAt}`.as("end_queued_at") })
    .from(t.remoteStatuses)
    .where(eq(t.remoteStatuses.id, statusId)),
);

export const findRemotePollFetchedAt = statement<[statusId: string]>((statusId) =>
  qb
    .select({ poll_fetched_at: t.remoteStatuses.pollFetchedAt })
    .from(t.remoteStatuses)
    .where(eq(t.remoteStatuses.id, statusId)),
);

export const findRemoteStatusById = statement<[id: string]>((id) =>
  qb
    .select({
      id: t.remoteStatuses.id,
      actor_uri: t.remoteStatuses.actorUri,
      object_uri: t.remoteStatuses.objectUri,
      url: t.remoteStatuses.url,
      content_html: t.remoteStatuses.contentHtml,
      spoiler_text: t.remoteStatuses.spoilerText,
      visibility: t.remoteStatuses.visibility,
      sensitive: t.remoteStatuses.sensitive,
      language: t.remoteStatuses.language,
      published_at: t.remoteStatuses.publishedAt,
      edited_at: t.remoteStatuses.editedAt,
      media_json: t.remoteStatuses.mediaJson,
      card_json: t.remoteStatuses.cardJson,
      poll_json: t.remoteStatuses.pollJson,
      quote_policy_json: t.remoteStatuses.quotePolicyJson,
    })
    .from(t.remoteStatuses)
    .where(eq(t.remoteStatuses.id, id)),
);

export const findRemoteStatusByObjectUri = statement<[objectUri: string]>((objectUri) =>
  qb
    .select({
      id: t.remoteStatuses.id,
      actor_uri: t.remoteStatuses.actorUri,
      object_uri: t.remoteStatuses.objectUri,
      url: t.remoteStatuses.url,
      content_html: t.remoteStatuses.contentHtml,
      spoiler_text: t.remoteStatuses.spoilerText,
      visibility: t.remoteStatuses.visibility,
      sensitive: t.remoteStatuses.sensitive,
      language: t.remoteStatuses.language,
      published_at: t.remoteStatuses.publishedAt,
      edited_at: t.remoteStatuses.editedAt,
      media_json: t.remoteStatuses.mediaJson,
      card_json: t.remoteStatuses.cardJson,
      poll_json: t.remoteStatuses.pollJson,
      quote_policy_json: t.remoteStatuses.quotePolicyJson,
    })
    .from(t.remoteStatuses)
    .where(eq(t.remoteStatuses.objectUri, objectUri)),
);

export const findRemoteStatusRefsByObjectUris = statement<[objectUrisJson: string]>(
  (objectUrisJson) =>
    qb
      .select({
        id: t.remoteStatuses.id,
        object_uri: t.remoteStatuses.objectUri,
        actor_uri: t.remoteStatuses.actorUri,
      })
      .from(t.remoteStatuses)
      .where(inJsonList(t.remoteStatuses.objectUri, objectUrisJson)),
);

export const findRemoteStatusReplyTargetByObjectUri = statement<[objectUri: string]>((objectUri) =>
  qb
    .select({
      id: t.remoteStatuses.id,
      object_uri: t.remoteStatuses.objectUri,
      visibility: t.remoteStatuses.visibility,
      limited_from_direct: t.remoteStatuses.limitedFromDirect,
      in_reply_to_uri: t.remoteStatuses.inReplyToUri,
      in_reply_to_account_id: t.remoteStatuses.inReplyToAccountId,
      in_reply_to_actor_uri: t.remoteStatuses.inReplyToActorUri,
    })
    .from(t.remoteStatuses)
    .where(eq(t.remoteStatuses.objectUri, objectUri)),
);

export const findRemoteStatusReplyTargets = statement<[idsJson: string]>((idsJson) =>
  qb
    .select({
      id: t.remoteStatuses.id,
      object_uri: t.remoteStatuses.objectUri,
      visibility: t.remoteStatuses.visibility,
      limited_from_direct: t.remoteStatuses.limitedFromDirect,
      in_reply_to_uri: t.remoteStatuses.inReplyToUri,
      in_reply_to_account_id: t.remoteStatuses.inReplyToAccountId,
      in_reply_to_actor_uri: t.remoteStatuses.inReplyToActorUri,
    })
    .from(t.remoteStatuses)
    .where(inJsonList(t.remoteStatuses.id, idsJson)),
);

export const findRemoteStatusReplyTargetsByObjectUris = statement<[objectUrisJson: string]>(
  (objectUrisJson) =>
    qb
      .select({
        id: t.remoteStatuses.id,
        object_uri: t.remoteStatuses.objectUri,
        visibility: t.remoteStatuses.visibility,
        limited_from_direct: t.remoteStatuses.limitedFromDirect,
        in_reply_to_uri: t.remoteStatuses.inReplyToUri,
        in_reply_to_account_id: t.remoteStatuses.inReplyToAccountId,
        in_reply_to_actor_uri: t.remoteStatuses.inReplyToActorUri,
      })
      .from(t.remoteStatuses)
      .where(inJsonList(t.remoteStatuses.objectUri, objectUrisJson)),
);

export const findRemoteStatusThreadRefresh = statement<[statusId: string]>((statusId) =>
  qb
    .select({
      context_fetched_at: t.remoteStatuses.contextFetchedAt,
      context_refreshed_at: t.remoteStatuses.contextRefreshedAt,
      context_refresh_count: t.remoteStatuses.contextRefreshCount,
    })
    .from(t.remoteStatuses)
    .where(eq(t.remoteStatuses.id, statusId)),
);

export const findRemoteStatusesByIds = statement<[idsJson: string]>((idsJson) =>
  qb
    .select({
      id: t.remoteStatuses.id,
      actor_uri: t.remoteStatuses.actorUri,
      object_uri: t.remoteStatuses.objectUri,
      url: t.remoteStatuses.url,
      content_html: t.remoteStatuses.contentHtml,
      spoiler_text: t.remoteStatuses.spoilerText,
      visibility: t.remoteStatuses.visibility,
      sensitive: t.remoteStatuses.sensitive,
      language: t.remoteStatuses.language,
      published_at: t.remoteStatuses.publishedAt,
      edited_at: t.remoteStatuses.editedAt,
      media_json: t.remoteStatuses.mediaJson,
      card_json: t.remoteStatuses.cardJson,
      poll_json: t.remoteStatuses.pollJson,
      quote_policy_json: t.remoteStatuses.quotePolicyJson,
    })
    .from(t.remoteStatuses)
    .where(inJsonList(t.remoteStatuses.id, idsJson)),
);

/**
 * The remote reply at `$1` when its chain of thread jobs stopped at the hop
 * limit: its claim holds `$2`, a time that never goes stale.
 */
export const findRemoteThreadResolveExhausted = statement<[objectUri: string, exhausted: string]>(
  (objectUri, exhausted) =>
    qb
      .select({ id: t.remoteStatuses.id })
      .from(t.remoteStatuses)
      .where(
        and(
          eq(t.remoteStatuses.objectUri, objectUri),
          eq(t.remoteStatuses.threadResolveQueuedAt, exhausted),
        ),
      ),
);

export const finishRemoteStatusThreadBackfill = statement<[statusId: string, resultCount: number]>(
  (statusId, resultCount) =>
    qb
      .update(t.remoteStatuses)
      .set({
        contextRefreshedAt: sql`${t.remoteStatuses.contextFetchedAt}`,
        contextRefreshCount: sql`${resultCount}`,
      })
      .where(eq(t.remoteStatuses.id, statusId)),
);

/**
 * The reply's `in_reply_to_account_id`: a local parent's author, or a held
 * remote parent's, or, when the note's author wrote that parent and it is
 * itself a reply, whom the parent answers (Mastodon's
 * `carried_over_reply_to_account_id`). `inReplyToLocalId` is the local
 * status `inReplyToUri` names, if it names one.
 * The row of a note that was not stored when its object URI was read. It has
 * no ON CONFLICT: a row another delivery stored at the URI since then fails
 * the batch on the unique object_uri, where upsertRemoteStatus.sql would
 * update that row and leave the batch keyed on an id no row holds.
 */
export const insertRemoteStatus = statement<
  [
    id: string,
    actorUri: string,
    objectUri: string,
    url: string | null,
    contentHtml: string,
    spoilerText: string,
    visibility: string,
    sensitive: number,
    language: string | null,
    publishedAt: string,
    mediaJson: string,
    createdAt: string,
    updatedAt: string,
    inReplyToUri: string | null,
    editedAt: string | null,
    pollJson: string | null,
    quotePolicyJson: string | null,
    inReplyToLocalId: string | null,
  ]
>(
  (
    id,
    actorUri,
    objectUri,
    url,
    contentHtml,
    spoilerText,
    visibility,
    sensitive,
    language,
    publishedAt,
    mediaJson,
    createdAt,
    updatedAt,
    inReplyToUri,
    editedAt,
    pollJson,
    quotePolicyJson,
    inReplyToLocalId,
  ) => sql`INSERT INTO ${t.remoteStatuses} (
  id, actor_uri, object_uri, url, content_html, spoiler_text,
  visibility, sensitive, language, published_at, media_json, created_at, updated_at, in_reply_to_uri, edited_at, poll_json, quote_policy_json,
  in_reply_to_account_id, in_reply_to_actor_uri
) VALUES (${id}, ${actorUri}, ${objectUri}, ${url}, ${contentHtml}, ${spoilerText}, ${visibility}, ${sensitive}, ${language}, ${publishedAt}, ${mediaJson}, ${createdAt}, ${updatedAt}, ${inReplyToUri}, ${editedAt}, ${pollJson}, ${quotePolicyJson},
  CASE WHEN ${inReplyToLocalId} IS NOT NULL
    THEN (SELECT l.account_id FROM ${t.statuses} l WHERE l.id = ${inReplyToLocalId})
    ELSE (SELECT p.in_reply_to_account_id FROM ${t.remoteStatuses} p
          WHERE p.object_uri = ${inReplyToUri} AND p.actor_uri = ${actorUri})
  END,
  CASE WHEN ${inReplyToLocalId} IS NULL
    THEN (SELECT CASE WHEN p.actor_uri = ${actorUri}
                       AND (p.in_reply_to_uri IS NOT NULL OR p.in_reply_to_account_id IS NOT NULL
                            OR p.in_reply_to_actor_uri IS NOT NULL)
                      THEN p.in_reply_to_actor_uri ELSE p.actor_uri END
          FROM ${t.remoteStatuses} p WHERE p.object_uri = ${inReplyToUri})
  END
)`,
);

/**
 * Which of the given object URIs name a cached remote status.
 */
export const listCachedRemoteStatusUris = statement<[objectUrisJson: string]>((objectUrisJson) =>
  qb
    .select({ object_uri: t.remoteStatuses.objectUri })
    .from(t.remoteStatuses)
    .where(inJsonList(t.remoteStatuses.objectUri, objectUrisJson)),
);

export const listRemoteActorHomeEntryIds = statement<[actorUri: string, limit: number]>(
  (actorUri, limit) => sql`SELECT id FROM (
  SELECT id FROM ${t.remoteStatuses}
  WHERE actor_uri = ${actorUri} AND visibility IN ('public', 'unlisted', 'private')
  UNION ALL
  SELECT id FROM ${t.remoteBoosts} WHERE actor_uri = ${actorUri}
) ORDER BY id DESC LIMIT ${limit}`,
);

export const listRemoteStatusCards = statement<[idsJson: string]>((idsJson) =>
  qb
    .select({ id: t.remoteStatuses.id, card_json: t.remoteStatuses.cardJson })
    .from(t.remoteStatuses)
    .where(and(isNotNull(t.remoteStatuses.cardJson), inJsonList(t.remoteStatuses.id, idsJson))),
);

/**
 * The remote statuses one retention run examines: the next `$3` ids after the
 * cursor and below the cutoff's id, walked through the primary key, so a run
 * reads at most `$3` rows however large the table is.
 */
export const listRemoteStatusRetentionSlice = statement<
  [afterId: string, beforeId: string, limit: number]
>((afterId, beforeId, limit) =>
  qb
    .select({ id: t.remoteStatuses.id, actor_uri: t.remoteStatuses.actorUri })
    .from(t.remoteStatuses)
    .where(and(gt(t.remoteStatuses.id, afterId), lt(t.remoteStatuses.id, beforeId)))
    .orderBy(asc(t.remoteStatuses.id))
    .limit(limit),
);

export const listRemoteThreadAncestors = statement<[objectUri: string, maxSteps: number]>(
  (objectUri, maxSteps) => sql`WITH RECURSIVE chain(id, in_reply_to_uri, depth, path) AS (
  SELECT r.id, r.in_reply_to_uri, 1, ',' || r.id || ',' FROM ${t.remoteStatuses} r WHERE r.object_uri = ${objectUri}
  UNION ALL
  SELECT p.id, p.in_reply_to_uri, chain.depth + 1, chain.path || p.id || ','
  FROM chain JOIN ${t.remoteStatuses} p ON p.object_uri = chain.in_reply_to_uri
  WHERE chain.depth < ${maxSteps} AND instr(chain.path, ',' || p.id || ',') = 0
)
SELECT r.id, r.actor_uri, r.object_uri, r.url, r.content_html, r.spoiler_text, r.visibility, r.sensitive, r.language, r.published_at, r.edited_at, r.media_json, r.card_json, r.poll_json, r.quote_policy_json, r.in_reply_to_uri, chain.depth
FROM chain JOIN ${t.remoteStatuses} r ON r.id = chain.id
ORDER BY chain.depth`,
);

/**
 * The cached public and unlisted replies `depth` levels below the remote
 * status `rootId`, in id order after `afterId`: one level of its reply tree,
 * found through `in_reply_to_uri`, each with its author, when it was
 * published, when its `replies` were last read, and whether it was cached
 * before the walk that started at `walkStartedAt` (`cached_before_walk`, 1 or
 * 0; `julianday` reads an ISO instant and SQLite's own `CURRENT_TIMESTAMP`
 * alike). Depth 0 is the root itself. A status already on the path from the
 * root is not visited again, so a self-reply or a reply cycle ends there,
 * as Mastodon's `FetchAllRepliesWorker` keeps the URIs it has seen.
 */
export const listRemoteThreadLevel = statement<
  [rootId: string, depth: number, afterId: string, limit: number, walkStartedAt: string]
>(
  (
    rootId,
    depth,
    afterId,
    limit,
    walkStartedAt,
  ) => sql`WITH RECURSIVE tree(id, object_uri, depth, path) AS (
  SELECT id, object_uri, 0, ',' || id || ',' FROM ${t.remoteStatuses} WHERE id = ${rootId}
  UNION ALL
  SELECT r.id, r.object_uri, tree.depth + 1, tree.path || r.id || ',' FROM tree
  JOIN ${t.remoteStatuses} r ON r.in_reply_to_uri = tree.object_uri
  WHERE tree.depth < ${depth} AND r.visibility IN ('public', 'unlisted')
    AND instr(tree.path, ',' || r.id || ',') = 0
)
SELECT tree.id, tree.object_uri, s.actor_uri, s.published_at, s.replies_fetched_at,
  CASE WHEN julianday(s.created_at) < julianday(${walkStartedAt}) THEN 1 ELSE 0 END AS cached_before_walk
FROM tree JOIN ${t.remoteStatuses} s ON s.id = tree.id
WHERE tree.depth = ${depth} AND tree.id > ${afterId} ORDER BY tree.id LIMIT ${limit}`,
);

export const listUnindexedRemoteStatuses = statement<[limit: number]>((limit) =>
  qb
    .select({
      id: t.remoteStatuses.id,
      content_html: t.remoteStatuses.contentHtml,
      visibility: t.remoteStatuses.visibility,
    })
    .from(t.remoteStatuses)
    .where(eq(t.remoteStatuses.tagsIndexed, literal(0)))
    .orderBy(desc(t.remoteStatuses.id))
    .limit(limit),
);

export const markRemotePollFetched = statement<[fetchedAt: string, statusId: string]>(
  (fetchedAt, statusId) =>
    qb
      .update(t.remoteStatuses)
      .set({ pollFetchedAt: sql`${fetchedAt}` })
      .where(and(eq(t.remoteStatuses.id, statusId), isNotNull(t.remoteStatuses.pollJson))),
);

export const markRemoteStatusTagsIndexed = statement<[id: string]>((id) =>
  qb.update(t.remoteStatuses).set({ tagsIndexed: 1 }).where(eq(t.remoteStatuses.id, id)),
);

/**
 * The last statement of the tag backfill's page; returns the statuses this
 * run indexed.
 */
export const markRemoteStatusesTagsIndexed = statement<[idsJson: string]>((idsJson) =>
  qb
    .update(t.remoteStatuses)
    .set({ tagsIndexed: 1 })
    .where(
      and(eq(t.remoteStatuses.tagsIndexed, literal(0)), inJsonList(t.remoteStatuses.id, idsJson)),
    )
    .returning({ id: t.remoteStatuses.id }),
);

/**
 * Delete the remote statuses of one retention slice, ids in ($1, $2], that
 * were last written before $3 and that nothing local needs. Each NOT EXISTS
 * is one equality on an indexed column. A direct or limited status is never
 * deleted.
 * Kept: statuses by an actor a local account follows (any state), that
 * follows one, or that was reported; statuses a local account favourited,
 * bookmarked, boosted, replied to, voted in, or muted the thread of; ones
 * quoting a local status or quoted by any status; ones mentioning a local
 * account (with the vote and quote rows, this keeps every status a
 * notification points at); replies to a local status ($4 starts every local
 * status URI) and replies to such a reply; ones a remaining remote status
 * replies to (its parent goes on a later pass, once the reply has gone); and
 * ones a followed or following actor boosted. Returns the deleted ids
 * (D1's `changes` also counts the cascaded rows). Deleting cascades to the
 * status's tags, edits, remote mentions, pins and the boosts of it.
 */
export const pruneRemoteStatusRetentionSlice = statement<
  [afterId: string, throughId: string, updatedBefore: string, localStatusUriPrefix: string]
>((afterId, throughId, updatedBefore, localStatusUriPrefix) =>
  qb
    .delete(t.remoteStatuses)
    .where(
      and(
        gt(t.remoteStatuses.id, afterId),
        lte(t.remoteStatuses.id, throughId),
        lt(t.remoteStatuses.updatedAt, updatedBefore),
        sql`${t.remoteStatuses.visibility} NOT IN ('direct', 'limited')`,
        or(
          isNull(t.remoteStatuses.inReplyToUri),
          sql`substr(${t.remoteStatuses.inReplyToUri}, 1, length(${localStatusUriPrefix})) <> ${localStatusUriPrefix}`,
        ),
        sql`NOT EXISTS (SELECT 1 FROM outbound_follows f WHERE f.actor_uri = ${t.remoteStatuses.actorUri})`,
        sql`NOT EXISTS (SELECT 1 FROM remote_follows f WHERE f.remote_actor_uri = ${t.remoteStatuses.actorUri})`,
        sql`NOT EXISTS (SELECT 1 FROM reports r WHERE r.target_actor_uri = ${t.remoteStatuses.actorUri})`,
        sql`NOT EXISTS (SELECT 1 FROM favourites f WHERE f.remote_status_id = ${t.remoteStatuses.id})`,
        sql`NOT EXISTS (SELECT 1 FROM bookmarks b WHERE b.remote_status_id = ${t.remoteStatuses.id})`,
        sql`NOT EXISTS (SELECT 1 FROM statuses s WHERE s.reblog_of_remote_id = ${t.remoteStatuses.id})`,
        sql`NOT EXISTS (SELECT 1 FROM statuses s WHERE s.in_reply_to_uri = ${t.remoteStatuses.objectUri})`,
        sql`NOT EXISTS (SELECT 1 FROM remote_statuses c WHERE c.in_reply_to_uri = ${t.remoteStatuses.objectUri})`,
        sql`NOT EXISTS (
    SELECT 1 FROM remote_statuses p
    WHERE p.object_uri = ${t.remoteStatuses.inReplyToUri}
      AND substr(p.in_reply_to_uri, 1, length(${localStatusUriPrefix})) = ${localStatusUriPrefix}
  )`,
        sql`NOT EXISTS (SELECT 1 FROM status_quotes q WHERE q.quoted_remote_status_id = ${t.remoteStatuses.id})`,
        sql`NOT EXISTS (
    SELECT 1 FROM status_quotes q
    WHERE q.remote_status_id = ${t.remoteStatuses.id} AND q.quoted_status_id IS NOT NULL
  )`,
        sql`NOT EXISTS (SELECT 1 FROM remote_poll_own_votes v WHERE v.status_id = ${t.remoteStatuses.id})`,
        sql`NOT EXISTS (SELECT 1 FROM remote_status_mentions m WHERE m.status_id = ${t.remoteStatuses.id})`,
        sql`NOT EXISTS (SELECT 1 FROM status_mutes m WHERE m.thread_root_status_id = ${t.remoteStatuses.id})`,
        sql`NOT EXISTS (
    SELECT 1 FROM remote_boosts b
    WHERE b.remote_status_id = ${t.remoteStatuses.id}
      AND (
        EXISTS (SELECT 1 FROM outbound_follows f WHERE f.actor_uri = b.actor_uri)
        OR EXISTS (SELECT 1 FROM remote_follows f WHERE f.remote_actor_uri = b.actor_uri)
      )
  )`,
      ),
    )
    .returning({ id: t.remoteStatuses.id }),
);

/**
 * Put back the fetch time a failed refresh claimed, unless something else
 * recorded a fetch since.
 */
export const releaseRemotePollRefresh = statement<
  [previousFetchedAt: string | null, statusId: string, claimedAt: string]
>((previousFetchedAt, statusId, claimedAt) =>
  qb
    .update(t.remoteStatuses)
    .set({ pollFetchedAt: sql`${previousFetchedAt}` })
    .where(and(eq(t.remoteStatuses.id, statusId), eq(t.remoteStatuses.pollFetchedAt, claimedAt))),
);

export const releaseRemoteStatusThreadBackfill = statement<[statusId: string, claimedAt: string]>(
  (statusId, claimedAt) =>
    qb
      .update(t.remoteStatuses)
      .set({ contextFetchedAt: null })
      .where(
        and(eq(t.remoteStatuses.id, statusId), eq(t.remoteStatuses.contextFetchedAt, claimedAt)),
      ),
);

export const releaseRemoteStatusThreadResolve = statement<[statusId: string, claimedAt: string]>(
  (statusId, claimedAt) =>
    qb
      .update(t.remoteStatuses)
      .set({ threadResolveQueuedAt: null })
      .where(
        and(
          eq(t.remoteStatuses.id, statusId),
          eq(t.remoteStatuses.threadResolveQueuedAt, claimedAt),
        ),
      ),
);

/**
 * `updated_at` is written as the instants the other writers of the row
 * store, not as CURRENT_TIMESTAMP's 'YYYY-MM-DD HH:MM:SS': the heal of a row
 * whose edit date does not read orders a document against it.
 */
export const setRemoteStatusCard = statement<
  [id: string, cardJson: string, cardUrl: string, onlyIfMissing: number]
>((id, cardJson, cardUrl, onlyIfMissing) =>
  qb
    .update(t.remoteStatuses)
    .set({
      cardJson: sql`${cardJson}`,
      cardUrl: sql`${cardUrl}`,
      updatedAt: sql`strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`,
    })
    .where(
      and(
        eq(t.remoteStatuses.id, id),
        or(
          sql`${onlyIfMissing} = 0`,
          isNull(t.remoteStatuses.cardJson),
          sql`${t.remoteStatuses.cardUrl} IS NOT ${cardUrl}`,
        ),
      ),
    )
    .returning({ id: t.remoteStatuses.id }),
);

/**
 * Record that the reply tree walk read the remote status's `replies` now.
 */
export const stampRemoteStatusRepliesFetched = statement<[fetchedAt: string, statusId: string]>(
  (fetchedAt, statusId) =>
    qb
      .update(t.remoteStatuses)
      .set({ repliesFetchedAt: sql`${fetchedAt}` })
      .where(eq(t.remoteStatuses.id, statusId)),
);

/**
 * The reply's `in_reply_to_account_id`: a local parent's author, or a held
 * remote parent's, or, when the note's author wrote that parent and it is
 * itself a reply, whom the parent answers (Mastodon's
 * `carried_over_reply_to_account_id`). `inReplyToLocalId` is the local
 * status `inReplyToUri` names, if it names one.
 */
export const upsertRemoteStatus = statement<
  [
    id: string,
    actorUri: string,
    objectUri: string,
    url: string | null,
    contentHtml: string,
    spoilerText: string,
    visibility: string,
    sensitive: number,
    language: string | null,
    publishedAt: string,
    mediaJson: string,
    createdAt: string,
    updatedAt: string,
    inReplyToUri: string | null,
    editedAt: string | null,
    pollJson: string | null,
    quotePolicyJson: string | null,
    inReplyToLocalId: string | null,
  ]
>(
  (
    id,
    actorUri,
    objectUri,
    url,
    contentHtml,
    spoilerText,
    visibility,
    sensitive,
    language,
    publishedAt,
    mediaJson,
    createdAt,
    updatedAt,
    inReplyToUri,
    editedAt,
    pollJson,
    quotePolicyJson,
    inReplyToLocalId,
  ) => sql`INSERT INTO ${t.remoteStatuses} (
  id, actor_uri, object_uri, url, content_html, spoiler_text,
  visibility, sensitive, language, published_at, media_json, created_at, updated_at, in_reply_to_uri, edited_at, poll_json, quote_policy_json,
  in_reply_to_account_id, in_reply_to_actor_uri
) VALUES (${id}, ${actorUri}, ${objectUri}, ${url}, ${contentHtml}, ${spoilerText}, ${visibility}, ${sensitive}, ${language}, ${publishedAt}, ${mediaJson}, ${createdAt}, ${updatedAt}, ${inReplyToUri}, ${editedAt}, ${pollJson}, ${quotePolicyJson},
  CASE WHEN ${inReplyToLocalId} IS NOT NULL
    THEN (SELECT l.account_id FROM ${t.statuses} l WHERE l.id = ${inReplyToLocalId})
    ELSE (SELECT p.in_reply_to_account_id FROM ${t.remoteStatuses} p
          WHERE p.object_uri = ${inReplyToUri} AND p.actor_uri = ${actorUri})
  END,
  CASE WHEN ${inReplyToLocalId} IS NULL
    THEN (SELECT CASE WHEN p.actor_uri = ${actorUri}
                       AND (p.in_reply_to_uri IS NOT NULL OR p.in_reply_to_account_id IS NOT NULL
                            OR p.in_reply_to_actor_uri IS NOT NULL)
                      THEN p.in_reply_to_actor_uri ELSE p.actor_uri END
          FROM ${t.remoteStatuses} p WHERE p.object_uri = ${inReplyToUri})
  END
)
ON CONFLICT(object_uri) DO UPDATE SET
  card_json = CASE WHEN content_html = excluded.content_html THEN card_json ELSE NULL END,
  card_url = CASE WHEN content_html = excluded.content_html THEN card_url ELSE NULL END,
  content_html = excluded.content_html,
  spoiler_text = excluded.spoiler_text,
  visibility = excluded.visibility,
  sensitive = excluded.sensitive,
  language = excluded.language,
  published_at = excluded.published_at,
  url = excluded.url,
  media_json = excluded.media_json,
  poll_json = excluded.poll_json,
  quote_policy_json = excluded.quote_policy_json,
  edited_at = coalesce(excluded.edited_at, edited_at),
  updated_at = excluded.updated_at
WHERE remote_statuses.actor_uri = excluded.actor_uri`,
);
