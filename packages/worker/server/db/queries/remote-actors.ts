import { and, asc, desc, eq, gte, isNotNull, isNull, lt, ne, or, sql } from "drizzle-orm";
import { inJsonList, literal, qb, statement } from "../builder";
import * as t from "../schema";

/**
 * Mark the actor's key refetched now unless it was refetched after `before`,
 * so concurrent failed verifications refetch it once per window. Returns the
 * row when this claim took it.
 */
export const claimRemoteActorKeyRefetch = statement<
  [actorUri: string, before: string, now: string]
>((actorUri, before, now) =>
  qb
    .update(t.remoteActors)
    .set({ keyRefetchedAt: sql`${now}` })
    .where(
      and(
        eq(t.remoteActors.actorUri, actorUri),
        sql`coalesce(${t.remoteActors.keyRefetchedAt}, '') <= ${before}`,
      ),
    )
    .returning({ actor_uri: t.remoteActors.actorUri }),
);

/**
 * Mark the actor tried now when it is due (as `listStaleRemoteActorUris`
 * reads due), so a cron run and a handle lookup that both find it due
 * refresh it once, and an actor whose servers do not answer is tried again
 * only a day later. Returns the row when this claim took it.
 */
export const claimRemoteActorRefresh = statement<[actorUri: string, before: string, now: string]>(
  (actorUri, before, now) =>
    qb
      .update(t.remoteActors)
      .set({ refreshAttemptedAt: sql`${now}` })
      .where(
        and(
          eq(t.remoteActors.actorUri, actorUri),
          sql`max(coalesce(${t.remoteActors.lastWebfingeredAt}, ${t.remoteActors.fetchedAt}), coalesce(${t.remoteActors.refreshAttemptedAt}, '')) <= ${before}`,
        ),
      )
      .returning({ actor_uri: t.remoteActors.actorUri }),
);

export const claimRemoteOutboxBackfill = statement<
  [claimedAt: string, actorUri: string, staleBefore: string]
>((claimedAt, actorUri, staleBefore) =>
  qb
    .update(t.remoteActors)
    .set({ outboxFetchedAt: sql`${claimedAt}` })
    .where(
      and(
        eq(t.remoteActors.actorUri, actorUri),
        or(isNull(t.remoteActors.outboxFetchedAt), lt(t.remoteActors.outboxFetchedAt, staleBefore)),
      ),
    )
    .returning({ actor_uri: t.remoteActors.actorUri }),
);

export const deleteRemoteActor = statement<[actorUri: string]>((actorUri) =>
  qb
    .delete(t.remoteActors)
    .where(eq(t.remoteActors.actorUri, actorUri))
    .returning({ actor_uri: t.remoteActors.actorUri }),
);

/**
 * WebFinger now confirms `username@domain` for `actorUri` (or the handle's
 * own domain says it names `actorUri`, or, with '', nobody), so every other
 * row cached under that handle falls back to its own URI's authority. Mastodon
 * keys accounts by handle and hands the row to the newly verified URI
 * (`Account.find_remote` in `ActivityPub::ProcessAccountService`); rows here
 * are keyed by URI, so the other row gives the handle up instead. Matched as
 * `findRemoteActorByHandle` matches. Only a confirmed row can hold a domain
 * other than its URI's authority, and a confirmed row's URI passed actor
 * fetch's authority check, so `uri_authority` is a host it may take. A row
 * never confirmed keeps its domain: it is already its own URI's host (the URL
 * parser's, for a row cached before that check, whose `uri_authority` may
 * carry userinfo or a default port), and the confirmed row wins lookups.
 */
export const demoteRemoteActorHandle = statement<
  [username: string, domain: string, actorUri: string]
>((username, domain, actorUri) =>
  qb
    .update(t.remoteActors)
    .set({ domain: sql`lower(${t.remoteActors.uriAuthority})`, lastWebfingeredAt: null })
    .where(
      and(
        sql`lower(${t.remoteActors.username}) = lower(${username})`,
        sql`lower(${t.remoteActors.domain}) = lower(${domain})`,
        ne(t.remoteActors.actorUri, actorUri),
        isNotNull(t.remoteActors.lastWebfingeredAt),
      ),
    ),
);

/**
 * The actors the account blocks by either host, as `findActorDomainBlock` decides one.
 */
export const findActorDomainBlocksJson = statement<[accountId: string, actorUrisJson: string]>(
  (accountId, actorUrisJson) =>
    qb
      .select({ actor_uri: t.remoteActors.actorUri })
      .from(t.remoteActors)
      .where(
        and(
          inJsonList(t.remoteActors.actorUri, actorUrisJson),
          sql`EXISTS (
    SELECT 1 FROM account_domain_blocks adb
    WHERE adb.account_id = ${accountId} AND adb.domain IN (${t.remoteActors.host}, ${t.remoteActors.uriHost})
  )`,
        ),
      ),
);

/**
 * Handles are not unique: the row WebFinger confirmed last wins, then the
 * latest fetch, then the URI, so the answer never depends on row order.
 */
export const findRemoteActorByHandle = statement<[username: string, domain: string]>(
  (username, domain) =>
    qb
      .select({
        actor_uri: t.remoteActors.actorUri,
        username: t.remoteActors.username,
        domain: t.remoteActors.domain,
        inbox_uri: t.remoteActors.inboxUri,
        shared_inbox_uri: t.remoteActors.sharedInboxUri,
        display_name: t.remoteActors.displayName,
        profile_json: t.remoteActors.profileJson,
        moved_to: t.remoteActors.movedTo,
        outbox_uri: t.remoteActors.outboxUri,
        featured_uri: t.remoteActors.featuredUri,
        featured_tags_uri: t.remoteActors.featuredTagsUri,
        followers_uri: t.remoteActors.followersUri,
        following_uri: t.remoteActors.followingUri,
        fetched_at: t.remoteActors.fetchedAt,
        last_webfingered_at: t.remoteActors.lastWebfingeredAt,
      })
      .from(t.remoteActors)
      .where(
        and(
          sql`lower(${t.remoteActors.username}) = lower(${username})`,
          sql`lower(${t.remoteActors.domain}) = lower(${domain})`,
        ),
      )
      .orderBy(
        asc(sql`${t.remoteActors.lastWebfingeredAt} IS NULL`),
        desc(t.remoteActors.lastWebfingeredAt),
        desc(t.remoteActors.fetchedAt),
        asc(t.remoteActors.actorUri),
      )
      .limit(1),
);

export const findRemoteActorByUri = statement<[actorUri: string]>((actorUri) =>
  qb
    .select({
      actor_uri: t.remoteActors.actorUri,
      username: t.remoteActors.username,
      domain: t.remoteActors.domain,
      inbox_uri: t.remoteActors.inboxUri,
      shared_inbox_uri: t.remoteActors.sharedInboxUri,
      display_name: t.remoteActors.displayName,
      profile_json: t.remoteActors.profileJson,
      moved_to: t.remoteActors.movedTo,
      outbox_uri: t.remoteActors.outboxUri,
      featured_uri: t.remoteActors.featuredUri,
      featured_tags_uri: t.remoteActors.featuredTagsUri,
      followers_uri: t.remoteActors.followersUri,
      following_uri: t.remoteActors.followingUri,
      fetched_at: t.remoteActors.fetchedAt,
      last_webfingered_at: t.remoteActors.lastWebfingeredAt,
    })
    .from(t.remoteActors)
    .where(eq(t.remoteActors.actorUri, actorUri)),
);

/**
 * `handlesJson` lists `[username, domain]` pairs, compared without case. As
 * in findRemoteActorByHandle, the row WebFinger confirmed last answers for a
 * handle that several rows share.
 */
export const findRemoteActorsByHandlesJson = statement<[handlesJson: string]>(
  (
    handlesJson,
  ) => sql`SELECT actor_uri, username, domain, inbox_uri, shared_inbox_uri, display_name, profile_json, moved_to, outbox_uri, featured_uri, featured_tags_uri, followers_uri, following_uri, fetched_at, last_webfingered_at
FROM (
  SELECT actor_uri, username, domain, inbox_uri, shared_inbox_uri, display_name, profile_json, moved_to, outbox_uri, featured_uri, featured_tags_uri, followers_uri, following_uri, fetched_at, last_webfingered_at,
    ROW_NUMBER() OVER (
      PARTITION BY lower(username), lower(domain)
      ORDER BY last_webfingered_at IS NULL, last_webfingered_at DESC, fetched_at DESC, actor_uri
    ) AS handle_rank
  FROM ${t.remoteActors}
  JOIN json_each(${handlesJson}) AS handle
    ON lower(domain) = lower(json_extract(handle.value, '$[1]'))
    AND lower(username) = lower(json_extract(handle.value, '$[0]'))
)
WHERE handle_rank = 1`,
);

export const findRemoteActorsByUris = statement<[urisJson: string]>((urisJson) =>
  qb
    .select({
      actor_uri: t.remoteActors.actorUri,
      username: t.remoteActors.username,
      domain: t.remoteActors.domain,
      inbox_uri: t.remoteActors.inboxUri,
      shared_inbox_uri: t.remoteActors.sharedInboxUri,
      display_name: t.remoteActors.displayName,
      profile_json: t.remoteActors.profileJson,
      moved_to: t.remoteActors.movedTo,
      outbox_uri: t.remoteActors.outboxUri,
      featured_uri: t.remoteActors.featuredUri,
      featured_tags_uri: t.remoteActors.featuredTagsUri,
      followers_uri: t.remoteActors.followersUri,
      following_uri: t.remoteActors.followingUri,
      fetched_at: t.remoteActors.fetchedAt,
      last_webfingered_at: t.remoteActors.lastWebfingeredAt,
    })
    .from(t.remoteActors)
    .where(inJsonList(t.remoteActors.actorUri, urisJson)),
);

/** The remote actors the local notes `statusIdsJson` show as mentions. */
export const findMentionedRemoteActors = statement<[statusIdsJson: string]>((statusIdsJson) =>
  qb
    .select({
      actor_uri: t.remoteActors.actorUri,
      username: t.remoteActors.username,
      domain: t.remoteActors.domain,
      inbox_uri: t.remoteActors.inboxUri,
      shared_inbox_uri: t.remoteActors.sharedInboxUri,
      display_name: t.remoteActors.displayName,
      profile_json: t.remoteActors.profileJson,
      moved_to: t.remoteActors.movedTo,
      outbox_uri: t.remoteActors.outboxUri,
      featured_uri: t.remoteActors.featuredUri,
      featured_tags_uri: t.remoteActors.featuredTagsUri,
      followers_uri: t.remoteActors.followersUri,
      following_uri: t.remoteActors.followingUri,
      fetched_at: t.remoteActors.fetchedAt,
      last_webfingered_at: t.remoteActors.lastWebfingeredAt,
    })
    .from(t.remoteActors)
    .where(
      sql`${t.remoteActors.actorUri} IN (
        SELECT actor_uri FROM status_remote_mentions
        WHERE status_id IN (SELECT value FROM json_each(${statusIdsJson})) AND silent = 0
      )`,
    ),
);

/**
 * The inboxes beyond its followers' that may hold a copy of a local account,
 * as Mastodon's `AccountReachFinder`: the remote actors that reported it,
 * those its latest 200 statuses since $2 mention, and those it followed or
 * asked to follow since $2. A shared inbox stands for its actors. Leaves out
 * the actors an admin suspended.
 */
export const listAccountReachInboxes = statement<[accountId: string, since: string, limit: number]>(
  (
    accountId,
    since,
    limit,
  ) => sql`SELECT DISTINCT COALESCE(a.shared_inbox_uri, a.inbox_uri) AS inbox_uri
FROM (
  SELECT reporter_actor_uri AS actor_uri FROM ${t.reports}
  WHERE target_account_id = ${accountId} AND reporter_actor_uri IS NOT NULL
  UNION
  SELECT actor_uri FROM ${t.statusRemoteMentions}
  WHERE status_id IN (
    SELECT id FROM ${t.statuses} WHERE account_id = ${accountId} AND created_at >= ${since}
    ORDER BY created_at DESC LIMIT 200
  )
  UNION
  SELECT actor_uri FROM ${t.outboundFollows} WHERE account_id = ${accountId} AND created_at >= ${since}
) i
JOIN ${t.remoteActors} a ON a.actor_uri = i.actor_uri
WHERE i.actor_uri NOT IN (SELECT actor_uri FROM ${t.remoteActorModeration} WHERE moderation = 'Suspended')
LIMIT ${limit}`,
);

/**
 * The inboxes of the remote actors this server knows, one per shared inbox,
 * those of the most recently fetched actors first. An actor on a server the
 * instance suspends, by its account domain's hostname (`host`) or its URI's
 * (`uri_host`), or by a domain above either, is left out: delivery drops its
 * inbox, so it would take a slot under `limit` for nothing.
 */
export const listKnownRemoteInboxes = statement<[limit: number]>((limit) =>
  qb
    .select({
      inbox_uri: sql`COALESCE(${t.remoteActors.sharedInboxUri}, ${t.remoteActors.inboxUri})`.as(
        "inbox_uri",
      ),
    })
    .from(t.remoteActors)
    .where(sql`${t.remoteActors.actorUri} NOT IN (
  SELECT actor_uri FROM remote_actor_domain_rules WHERE severity = 'suspend'
)`)
    .groupBy(sql`COALESCE(${t.remoteActors.sharedInboxUri}, ${t.remoteActors.inboxUri})`)
    .orderBy(desc(sql`MAX(${t.remoteActors.fetchedAt})`))
    .limit(limit),
);

export const listPeerDomains = statement<[]>(() =>
  qb
    .selectDistinct({ domain: sql`${t.remoteActors.host}`.as("domain") })
    .from(t.remoteActors)
    .where(ne(t.remoteActors.host, literal("")))
    .orderBy(asc(sql`domain`)),
);

/**
 * The actors that name a `featuredCollections` and were fetched since it
 * was last queued for reading, the longest waiting first.
 */
export const listRemoteActorsDueCollectionSync = statement<[limit: number]>((limit) =>
  qb
    .select({ actor_uri: t.remoteActors.actorUri, fetched_at: t.remoteActors.fetchedAt })
    .from(t.remoteActors)
    .where(
      and(
        sql`json_extract(${t.remoteActors.profileJson}, '$.featuredCollectionsUri') IS NOT NULL`,
        or(
          isNull(t.remoteActors.collectionsSyncedAt),
          lt(t.remoteActors.collectionsSyncedAt, t.remoteActors.fetchedAt),
        ),
      ),
    )
    .orderBy(asc(t.remoteActors.fetchedAt))
    .limit(limit),
);

/**
 * The actors fetched since their profile's links were last looked at,
 * the longest waiting first.
 */
export const listRemoteActorsDueLinkCheck = statement<[limit: number]>((limit) =>
  qb
    .select({
      actor_uri: t.remoteActors.actorUri,
      profile_json: t.remoteActors.profileJson,
      fetched_at: t.remoteActors.fetchedAt,
    })
    .from(t.remoteActors)
    .where(
      or(
        isNull(t.remoteActors.linksCheckedAt),
        lt(t.remoteActors.linksCheckedAt, t.remoteActors.fetchedAt),
      ),
    )
    .orderBy(asc(t.remoteActors.fetchedAt))
    .limit(limit),
);

/**
 * Oldest first by the later of its last confirmation (its fetch, when
 * WebFinger never confirmed it) and its last refresh attempt, read from
 * `idx_remote_actors_refresh_due` without sorting the stale rows.
 */
export const listStaleRemoteActorUris = statement<[before: string, limit: number]>(
  (before, limit) =>
    qb
      .select({ actor_uri: t.remoteActors.actorUri })
      .from(t.remoteActors)
      .where(
        sql`max(coalesce(${t.remoteActors.lastWebfingeredAt}, ${t.remoteActors.fetchedAt}), coalesce(${t.remoteActors.refreshAttemptedAt}, '')) <= ${before}`,
      )
      .orderBy(
        asc(
          sql`max(coalesce(${t.remoteActors.lastWebfingeredAt}, ${t.remoteActors.fetchedAt}), coalesce(${t.remoteActors.refreshAttemptedAt}, ''))`,
        ),
      )
      .limit(limit),
);

/**
 * The inboxes of the remote actors a status reached, as Mastodon's
 * `StatusReachFinder` with `unsafe: true` (the reach `RevokeQuoteService`
 * withdraws a stamp from): the actors a status mentions (a remote one's
 * `remote_status_remote_mentions`; a mentioned actor not cached is not
 * reached), the actors that boosted or favourited it, and the authors of
 * cached replies to it.
 * One of $1 (a local status) and $2 (a remote status) is '' and matches
 * nothing; $3 is the status's URI. A shared inbox stands for its actors.
 * Leaves out the actors an admin suspended.
 */
export const listStatusReachInboxes = statement<
  [localStatusId: string, remoteStatusId: string, statusUri: string]
>(
  (
    localStatusId,
    remoteStatusId,
    statusUri,
  ) => sql`SELECT DISTINCT COALESCE(a.shared_inbox_uri, a.inbox_uri) AS inbox_uri
FROM (
  -- Nested, as D1 caps the terms of one compound SELECT.
  SELECT actor_uri FROM (
    SELECT actor_uri FROM ${t.statusRemoteMentions} WHERE status_id = ${localStatusId}
    UNION ALL
    SELECT actor_uri FROM ${t.remoteStatusRemoteMentions} WHERE status_id = ${remoteStatusId}
  )
  UNION
  SELECT remote_actor_uri AS actor_uri FROM ${t.remoteAnnounces} WHERE status_id = ${localStatusId}
  UNION
  SELECT remote_actor_uri AS actor_uri FROM ${t.remoteFavourites} WHERE status_id = ${localStatusId}
  UNION
  SELECT actor_uri FROM ${t.remoteBoosts}
  WHERE (local_status_id = ${localStatusId} AND ${localStatusId} <> '') OR (remote_status_id = ${remoteStatusId} AND ${remoteStatusId} <> '')
  UNION
  SELECT actor_uri FROM ${t.remoteStatuses} WHERE in_reply_to_uri = ${statusUri}
) i
JOIN ${t.remoteActors} a ON a.actor_uri = i.actor_uri
WHERE i.actor_uri NOT IN (SELECT actor_uri FROM ${t.remoteActorModeration} WHERE moderation = 'Suspended')`,
);

/**
 * `syncedJson` lists `[actorUri, fetchedAt]` pairs: each actor is marked
 * only while it holds the version that was listed.
 */
export const markRemoteActorCollectionsSynced = statement<[syncedJson: string]>((syncedJson) =>
  qb
    .update(t.remoteActors)
    .set({ collectionsSyncedAt: sql`${t.remoteActors.fetchedAt}` })
    .where(
      and(
        sql`${t.remoteActors.actorUri} IN (SELECT json_extract(value, '$[0]') FROM json_each(${syncedJson}))`,
        sql`${t.remoteActors.fetchedAt} = (
    SELECT json_extract(value, '$[1]') FROM json_each(${syncedJson})
    WHERE json_extract(value, '$[0]') = ${t.remoteActors.actorUri}
  )`,
      ),
    ),
);

/**
 * `checkedJson` lists `[actorUri, fetchedAt]` pairs: each actor is marked
 * only while it holds the version that was listed.
 */
export const markRemoteActorLinksChecked = statement<[checkedJson: string]>((checkedJson) =>
  qb
    .update(t.remoteActors)
    .set({ linksCheckedAt: sql`${t.remoteActors.fetchedAt}` })
    .where(
      and(
        sql`${t.remoteActors.actorUri} IN (SELECT json_extract(value, '$[0]') FROM json_each(${checkedJson}))`,
        sql`${t.remoteActors.fetchedAt} = (
    SELECT json_extract(value, '$[1]') FROM json_each(${checkedJson})
    WHERE json_extract(value, '$[0]') = ${t.remoteActors.actorUri}
  )`,
      ),
    ),
);

/**
 * Only while the field still holds the value that was checked.
 */
export const markRemoteProfileFieldVerified = statement<
  [verifiedAt: string, actorUri: string, fieldIndex: number, value: string]
>((verifiedAt, actorUri, fieldIndex, value) =>
  qb
    .update(t.remoteActors)
    .set({
      profileJson: sql`json_set(${t.remoteActors.profileJson}, '$.fields[' || CAST(${fieldIndex} AS INTEGER) || '].verifiedAt', ${verifiedAt})`,
    })
    .where(
      and(
        eq(t.remoteActors.actorUri, actorUri),
        sql`json_extract(${t.remoteActors.profileJson}, '$.fields[' || CAST(${fieldIndex} AS INTEGER) || '].value') = ${value}`,
      ),
    ),
);

/**
 * Delete the actors of `$1` (the authors in one retention slice) cached
 * before $2 that nothing refers to any more: no status of theirs is left,
 * no local account follows, blocks, mutes, endorses, notes or reported them,
 * they follow, favourited, boosted or blocked no local account or status,
 * no local status mentions them, no notification comes from them, no
 * collection is theirs or features them, and an admin has not moderated them. Each NOT EXISTS is one indexed equality;
 * deleting cascades only to rows these probes found empty.
 */
export const pruneUnreferencedRemoteActors = statement<
  [actorUrisJson: string, cachedBefore: string]
>((actorUrisJson, cachedBefore) =>
  qb
    .delete(t.remoteActors)
    .where(
      and(
        inJsonList(t.remoteActors.actorUri, actorUrisJson),
        lt(t.remoteActors.createdAt, cachedBefore),
        sql`NOT EXISTS (SELECT 1 FROM remote_statuses s WHERE s.actor_uri = ${t.remoteActors.actorUri})`,
        sql`NOT EXISTS (SELECT 1 FROM outbound_follows f WHERE f.actor_uri = ${t.remoteActors.actorUri})`,
        sql`NOT EXISTS (SELECT 1 FROM remote_follows f WHERE f.remote_actor_uri = ${t.remoteActors.actorUri})`,
        sql`NOT EXISTS (SELECT 1 FROM remote_favourites f WHERE f.remote_actor_uri = ${t.remoteActors.actorUri})`,
        sql`NOT EXISTS (SELECT 1 FROM remote_announces r WHERE r.remote_actor_uri = ${t.remoteActors.actorUri})`,
        sql`NOT EXISTS (SELECT 1 FROM remote_boosts b WHERE b.actor_uri = ${t.remoteActors.actorUri})`,
        sql`NOT EXISTS (SELECT 1 FROM status_remote_mentions m WHERE m.actor_uri = ${t.remoteActors.actorUri})`,
        sql`NOT EXISTS (SELECT 1 FROM notifications n WHERE n.from_actor_uri = ${t.remoteActors.actorUri})`,
        sql`NOT EXISTS (SELECT 1 FROM blocks b WHERE b.target_actor_uri = ${t.remoteActors.actorUri})`,
        sql`NOT EXISTS (SELECT 1 FROM mutes m WHERE m.target_actor_uri = ${t.remoteActors.actorUri})`,
        sql`NOT EXISTS (SELECT 1 FROM endorsements e WHERE e.target_actor_uri = ${t.remoteActors.actorUri})`,
        sql`NOT EXISTS (SELECT 1 FROM account_notes n WHERE n.target_actor_uri = ${t.remoteActors.actorUri})`,
        sql`NOT EXISTS (SELECT 1 FROM remote_blocks b WHERE b.actor_uri = ${t.remoteActors.actorUri})`,
        sql`NOT EXISTS (SELECT 1 FROM remote_actor_moderation m WHERE m.actor_uri = ${t.remoteActors.actorUri})`,
        sql`NOT EXISTS (SELECT 1 FROM reports r WHERE r.target_actor_uri = ${t.remoteActors.actorUri})`,
        sql`NOT EXISTS (SELECT 1 FROM reports r WHERE r.reporter_actor_uri = ${t.remoteActors.actorUri})`,
        sql`NOT EXISTS (SELECT 1 FROM collection_items i WHERE i.actor_uri = ${t.remoteActors.actorUri})`,
        sql`NOT EXISTS (SELECT 1 FROM remote_collections c WHERE c.actor_uri = ${t.remoteActors.actorUri})`,
        sql`NOT EXISTS (SELECT 1 FROM remote_collection_items i WHERE i.actor_uri = ${t.remoteActors.actorUri})`,
      ),
    )
    .returning({ actor_uri: t.remoteActors.actorUri }),
);

export const releaseRemoteOutboxBackfill = statement<[actorUri: string, claimedAt: string]>(
  (actorUri, claimedAt) =>
    qb
      .update(t.remoteActors)
      .set({ outboxFetchedAt: null })
      .where(
        and(eq(t.remoteActors.actorUri, actorUri), eq(t.remoteActors.outboxFetchedAt, claimedAt)),
      ),
);

export const searchPeerDomains = statement<[prefix: string, limit: number]>((prefix, limit) =>
  qb
    .selectDistinct({ domain: sql`${t.remoteActors.host}`.as("domain") })
    .from(t.remoteActors)
    .where(
      and(
        ne(t.remoteActors.host, literal("")),
        gte(t.remoteActors.host, prefix),
        sql`${t.remoteActors.host} < ${prefix} || char(1114111)`,
        sql`${t.remoteActors.host} NOT IN (SELECT lower(domain) FROM domain_blocks)`,
      ),
    )
    .orderBy(asc(sql`domain`))
    .limit(limit),
);

/**
 * The rows account search may list, so OFFSET counts listed accounts. Each
 * clause is a rule `searchableRemoteActors` applies: the actor is not
 * suspended; neither its account domain's hostname (`host`) nor its URI's
 * (`uri_host`) is suspended, by itself or a domain above it, as
 * `suspendedDomains` matches them; and, when there is an allow list,
 * `allowListAdmits` the authority, with or without its port, and the URI host.
 */
export const searchRemoteActors = statement<
  [term: string, allowHostsJson: string, limit: number, offset: number]
>(
  (
    term,
    allowHostsJson,
    limit,
    offset,
  ) => sql`SELECT actor_uri, username, domain, inbox_uri, shared_inbox_uri, display_name, profile_json, moved_to, outbox_uri, featured_uri, featured_tags_uri, followers_uri, following_uri, fetched_at
FROM ${t.remoteActors}
WHERE instr(lower(username || '@' || domain), lower(${term})) > 0
  AND actor_uri NOT IN (SELECT actor_uri FROM ${t.remoteActorModeration} WHERE moderation = 'Suspended')
  AND NOT EXISTS (
    SELECT 1 FROM ${t.remoteActorRules} x
    WHERE x.actor_uri = remote_actors.actor_uri AND x.severity = 'suspend'
  )
  AND (json_array_length(${allowHostsJson}) = 0 OR uri_host IN (SELECT value FROM json_each(${allowHostsJson})))
  AND (json_array_length(${allowHostsJson}) = 0 OR EXISTS (
    SELECT 1 FROM json_each(${allowHostsJson}) AS allow
    WHERE allow.value = lower(domain)
      OR (substr(lower(domain), 1, length(allow.value) + 1) = allow.value || ':'
        AND length(domain) > length(allow.value) + 1
        AND substr(domain, length(allow.value) + 2) NOT GLOB '*[^0-9]*')
  ))
ORDER BY actor_uri DESC LIMIT ${limit} OFFSET ${offset}`,
);

export const setRemoteActorMovedTo = statement<[actorUri: string, movedTo: string | null]>(
  (actorUri, movedTo) =>
    qb
      .update(t.remoteActors)
      .set({ movedTo: sql`${movedTo}` })
      .where(eq(t.remoteActors.actorUri, actorUri)),
);

/**
 * A suspended actor (`suspended_remote_actors`) keeps its
 * cached name, profile, featured collection and `fetched_at`, as Mastodon's
 * `ProcessAccountService` skips `set_immediate_attributes!` and
 * `set_fetchable_attributes!`; its profile URL, `bot` and `publishedAt`
 * follow the document, as `set_immediate_protocol_attributes!` writes `url`,
 * `actor_type` and `created_at`. Returns what the row holds.
 */
export const upsertRemoteActor = statement<
  [
    actorUri: string,
    username: string,
    domain: string,
    inboxUri: string,
    sharedInboxUri: string | null,
    displayName: string,
    fetchedAt: string,
    createdAt: string,
    updatedAt: string,
    profileJson: string,
    outboxUri: string | null,
    featuredUri: string | null,
    webfingeredAt: string | null,
    followersUri: string | null,
    followingUri: string | null,
    featuredTagsUri: string | null,
  ]
>(
  (
    actorUri,
    username,
    domain,
    inboxUri,
    sharedInboxUri,
    displayName,
    fetchedAt,
    createdAt,
    updatedAt,
    profileJson,
    outboxUri,
    featuredUri,
    webfingeredAt,
    followersUri,
    followingUri,
    featuredTagsUri,
  ) => sql`INSERT INTO ${t.remoteActors} (
  actor_uri, username, domain, inbox_uri, shared_inbox_uri,
  display_name, fetched_at, created_at, updated_at, profile_json,
  outbox_uri, featured_uri, last_webfingered_at, followers_uri, following_uri, featured_tags_uri
) VALUES (${actorUri}, ${username}, ${domain}, ${inboxUri}, ${sharedInboxUri}, ${displayName}, ${fetchedAt}, ${createdAt}, ${updatedAt}, ${profileJson}, ${outboxUri}, ${featuredUri}, ${webfingeredAt}, ${followersUri}, ${followingUri}, ${featuredTagsUri})
ON CONFLICT(actor_uri) DO UPDATE SET
  username = excluded.username,
  domain = excluded.domain,
  inbox_uri = excluded.inbox_uri,
  shared_inbox_uri = excluded.shared_inbox_uri,
  display_name = CASE WHEN EXISTS (SELECT 1 FROM ${t.suspendedRemoteActors} s WHERE s.actor_uri = excluded.actor_uri)
    THEN remote_actors.display_name ELSE excluded.display_name END,
  profile_json = CASE WHEN NOT EXISTS (SELECT 1 FROM ${t.suspendedRemoteActors} s WHERE s.actor_uri = excluded.actor_uri)
    THEN excluded.profile_json
    WHEN json_valid(remote_actors.profile_json) THEN json_set(remote_actors.profile_json,
      '$.profileUrl', json(excluded.profile_json -> '$.profileUrl'),
      '$.bot', json(excluded.profile_json -> '$.bot'),
      '$.publishedAt', json(excluded.profile_json -> '$.publishedAt'))
    ELSE remote_actors.profile_json END,
  outbox_uri = excluded.outbox_uri,
  featured_uri = CASE WHEN EXISTS (SELECT 1 FROM ${t.suspendedRemoteActors} s WHERE s.actor_uri = excluded.actor_uri)
    THEN remote_actors.featured_uri ELSE excluded.featured_uri END,
  featured_tags_uri = excluded.featured_tags_uri,
  followers_uri = excluded.followers_uri,
  following_uri = excluded.following_uri,
  fetched_at = CASE WHEN EXISTS (SELECT 1 FROM ${t.suspendedRemoteActors} s WHERE s.actor_uri = excluded.actor_uri)
    THEN remote_actors.fetched_at ELSE excluded.fetched_at END,
  last_webfingered_at = excluded.last_webfingered_at,
  updated_at = excluded.updated_at
RETURNING display_name, profile_json, featured_uri, fetched_at`,
);

/**
 * `upsertRemoteActor` for a round trip that settled nothing: a new row takes
 * the handle given ($2, $3: the URI's authority), unconfirmed; a cached row
 * keeps the handle and confirmation time it holds as this runs, so a
 * confirmation another actor made during the round trip is not undone with a
 * value read before it. Returns the handle the row ends up with.
 * A suspended actor (`suspended_remote_actors`) keeps its
 * cached name, profile, featured collection and `fetched_at`, as Mastodon's
 * `ProcessAccountService` skips `set_immediate_attributes!` and
 * `set_fetchable_attributes!`; its profile URL, `bot` and `publishedAt`
 * follow the document, as `set_immediate_protocol_attributes!` writes `url`,
 * `actor_type` and `created_at`. Returns what the row holds.
 */
export const upsertRemoteActorKeepingHandle = statement<
  [
    actorUri: string,
    username: string,
    domain: string,
    inboxUri: string,
    sharedInboxUri: string | null,
    displayName: string,
    fetchedAt: string,
    createdAt: string,
    updatedAt: string,
    profileJson: string,
    outboxUri: string | null,
    featuredUri: string | null,
    followersUri: string | null,
    followingUri: string | null,
    featuredTagsUri: string | null,
  ]
>(
  (
    actorUri,
    username,
    domain,
    inboxUri,
    sharedInboxUri,
    displayName,
    fetchedAt,
    createdAt,
    updatedAt,
    profileJson,
    outboxUri,
    featuredUri,
    followersUri,
    followingUri,
    featuredTagsUri,
  ) => sql`INSERT INTO ${t.remoteActors} (
  actor_uri, username, domain, inbox_uri, shared_inbox_uri,
  display_name, fetched_at, created_at, updated_at, profile_json,
  outbox_uri, featured_uri, last_webfingered_at, followers_uri, following_uri, featured_tags_uri
) VALUES (${actorUri}, ${username}, ${domain}, ${inboxUri}, ${sharedInboxUri}, ${displayName}, ${fetchedAt}, ${createdAt}, ${updatedAt}, ${profileJson}, ${outboxUri}, ${featuredUri}, NULL, ${followersUri}, ${followingUri}, ${featuredTagsUri})
ON CONFLICT(actor_uri) DO UPDATE SET
  inbox_uri = excluded.inbox_uri,
  shared_inbox_uri = excluded.shared_inbox_uri,
  display_name = CASE WHEN EXISTS (SELECT 1 FROM ${t.suspendedRemoteActors} s WHERE s.actor_uri = excluded.actor_uri)
    THEN remote_actors.display_name ELSE excluded.display_name END,
  profile_json = CASE WHEN NOT EXISTS (SELECT 1 FROM ${t.suspendedRemoteActors} s WHERE s.actor_uri = excluded.actor_uri)
    THEN excluded.profile_json
    WHEN json_valid(remote_actors.profile_json) THEN json_set(remote_actors.profile_json,
      '$.profileUrl', json(excluded.profile_json -> '$.profileUrl'),
      '$.bot', json(excluded.profile_json -> '$.bot'),
      '$.publishedAt', json(excluded.profile_json -> '$.publishedAt'))
    ELSE remote_actors.profile_json END,
  outbox_uri = excluded.outbox_uri,
  featured_uri = CASE WHEN EXISTS (SELECT 1 FROM ${t.suspendedRemoteActors} s WHERE s.actor_uri = excluded.actor_uri)
    THEN remote_actors.featured_uri ELSE excluded.featured_uri END,
  featured_tags_uri = excluded.featured_tags_uri,
  followers_uri = excluded.followers_uri,
  following_uri = excluded.following_uri,
  fetched_at = CASE WHEN EXISTS (SELECT 1 FROM ${t.suspendedRemoteActors} s WHERE s.actor_uri = excluded.actor_uri)
    THEN remote_actors.fetched_at ELSE excluded.fetched_at END,
  updated_at = excluded.updated_at
RETURNING username, domain, last_webfingered_at, display_name, profile_json, featured_uri, fetched_at`,
);
